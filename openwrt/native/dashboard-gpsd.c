/*
 * dashboard-gpsd.c - Zero-dependency FTLC C23 GNSS NMEA daemon,
 *                    NTP SHM 0 Stratum-1 refclock feeder, and
 *                    atomic /tmp/dashboard-{gps,ntp}.json writer.
 *
 * Compiled with FTLC 0.5.4 (-O3 -march=x86-64 -mno-fma -mno-avx -Wall)
 * for OpenWrt x86_64 (Intel Atom C2358 Silvermont ISA safe:
 * zero libm, zero AVX/AVX2/AVX-512/FMA/BMI1/BMI2 opcodes).
 */

#define _GNU_SOURCE
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ipc.h>
#include <sys/shm.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

#define DEFAULT_DEVICE      "/dev/ttyUSB1"
#define DEFAULT_GPS_JSON    "/tmp/dashboard-gps.json"
#define DEFAULT_NTP_JSON    "/tmp/dashboard-ntp.json"

#define NTP_SHM_KEY_UNIT0   0x4e545030
#define MAX_NTP_SOURCES     16
#define LINE_BUF_SIZE       512
#define CMD_BUF_SIZE        8192

/* Standard chrony / ntpd SysV SHM refclock structure (96 bytes on x86_64) */
struct shmTime {
    int mode;
    volatile int count;
    time_t clockTimeStampSec;
    int clockTimeStampUSec;
    int _abi_pad0;
    time_t receiveTimeStampSec;
    int receiveTimeStampUSec;
    int leap;
    int precision;
    int nsamples;
    volatile int valid;
    unsigned clockTimeStampNSec;
    unsigned receiveTimeStampNSec;
    int dummy[8];
    int _abi_pad1;
};

_Static_assert(sizeof(struct shmTime) == 96, "struct shmTime must be 96 bytes on x86_64");

typedef struct {
    double lat;
    double lon;
    double alt_m;
    double speed_kmh;
    double course_deg;
    double hdop;
    double pdop;
    int64_t last_date_mono_ms;
    uint64_t sentence_count;
    int64_t last_nmea_mono_ms;
    int64_t last_serial_nmea_mono_ms;
    int64_t last_fix_mono_ms;
    uint64_t shm_updates;
    int64_t last_fed_gps_sec;
    int sats_used;
    int sats_gps;
    int sats_glonass;
    int sats_beidou;
    int sats_galileo;
    int year;
    int month;
    int day;
    int last_fed_gps_usec;
    bool present;
    bool fix;
    bool has_lat;
    bool has_lon;
    bool has_alt;
    bool has_speed;
    bool has_course;
    bool has_hdop;
    bool has_pdop;
    bool has_date;
    bool nmea_active;
    bool shm_attached;
    char fix_mode[16]; /* "no-fix", "2d", "3d" */
    char utc_time[32];
    char device[128];
    char source[32]; /* "serial", "mmcli", "none" */
} gps_state_t;

typedef struct {
    char mode[4];
    char state[4];
    char name[96];
    int stratum;
    int poll;
    int reach;
    bool has_last_rx;
    int64_t last_rx;
    double offset_ms;
} ntp_source_t;

typedef struct {
    bool present;
    bool server_active;
    int port;
    int stratum;
    bool is_stratum1;
    bool gps_locked;
    char ref_id[32];
    char ref_source[128];
    double offset_ms;
    double root_delay_ms;
    double root_dispersion_ms;
    double last_offset_ms;
    char leap_status[48];
    int source_count;
    ntp_source_t sources[MAX_NTP_SOURCES];
} ntp_state_t;

static volatile sig_atomic_t g_stop = 0;

static void handle_signal(int sig) {
    (void)sig;
    g_stop = 1;
}

static int64_t mono_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) {
        return 0;
    }
    return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000L);
}

static void format_local_hms(char *out, size_t cap) {
    time_t now = time(NULL);
    struct tm tm_now;
    if (localtime_r(&now, &tm_now) == NULL) {
        snprintf(out, cap, "00:00:00");
        return;
    }
    snprintf(out, cap, "%02d:%02d:%02d",
             tm_now.tm_hour, tm_now.tm_min, tm_now.tm_sec);
}

/* Howard Hinnant civil-to-days algorithm (pure integer, zero libm/timegm) */
static int64_t days_from_civil(int y, unsigned m, unsigned d) {
    y -= (m <= 2U) ? 1 : 0;
    int era = (y >= 0 ? y : y - 399) / 400;
    unsigned yoe = (unsigned)(y - era * 400);
    unsigned doy = (153U * (m + (m > 2U ? -3U : 9U)) + 2U) / 5U + d - 1U;
    unsigned doe = yoe * 365U + yoe / 4U - yoe / 100U + doy;
    return (int64_t)era * 146097LL + (int64_t)doe - 719468LL;
}

static int64_t utc_to_epoch(int year, int mon, int day, int hour, int min, int sec) {
    if (year < 2000 || year > 2199 || mon < 1 || mon > 12 || day < 1 || day > 31) {
        return -1;
    }
    if (hour < 0 || hour > 23 || min < 0 || min > 59 || sec < 0 || sec > 60) {
        return -1;
    }
    int64_t days = days_from_civil(year, (unsigned)mon, (unsigned)day);
    return days * 86400LL + (int64_t)hour * 3600LL + (int64_t)min * 60LL + (int64_t)sec;
}

static double clamp_neg_zero(double v, double eps) {
    return (v > -eps && v < eps) ? 0.0 : v;
}

static int json_escape(char *dst, size_t cap, const char *src) {
    size_t j = 0;
    if (!src) {
        src = "";
    }
    for (const unsigned char *p = (const unsigned char *)src; *p && j + 7 < cap; p++) {
        unsigned char c = *p;
        switch (c) {
            case '"':  dst[j++] = '\\'; dst[j++] = '"';  break;
            case '\\': dst[j++] = '\\'; dst[j++] = '\\'; break;
            case '\b': dst[j++] = '\\'; dst[j++] = 'b';  break;
            case '\f': dst[j++] = '\\'; dst[j++] = 'f';  break;
            case '\n': dst[j++] = '\\'; dst[j++] = 'n';  break;
            case '\r': dst[j++] = '\\'; dst[j++] = 'r';  break;
            case '\t': dst[j++] = '\\'; dst[j++] = 't';  break;
            default:
                if (c < 0x20U) {
                    j += (size_t)snprintf(dst + j, cap - j, "\\u%04x", (unsigned)c);
                } else {
                    dst[j++] = (char)c;
                }
                break;
        }
    }
    dst[j] = '\0';
    return (int)j;
}

static bool write_file_atomic(const char *path, const char *data, size_t len) {
    char tmp_path[256];
    snprintf(tmp_path, sizeof(tmp_path), "%s.tmp", path);

    int fd = open(tmp_path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (fd < 0) {
        return false;
    }

    size_t written = 0;
    while (written < len) {
        ssize_t n = write(fd, data + written, len - written);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            close(fd);
            unlink(tmp_path);
            return false;
        }
        written += (size_t)n;
    }

    if (close(fd) != 0) {
        unlink(tmp_path);
        return false;
    }

    if (rename(tmp_path, path) != 0) {
        unlink(tmp_path);
        return false;
    }
    return true;
}

/* ---------- SysV NTP SHM Unit 0 (0x4e545030) ---------- */

static struct shmTime *attach_ntp_shm0(void) {
    int shmid = shmget((key_t)NTP_SHM_KEY_UNIT0, sizeof(struct shmTime), IPC_CREAT | 0600);
    if (shmid < 0) {
        return NULL;
    }
    void *ptr = shmat(shmid, NULL, 0);
    if (ptr == (void *)-1) {
        return NULL;
    }
    return (struct shmTime *)ptr;
}

static void feed_ntp_shm0(struct shmTime *shm, gps_state_t *gps,
                          int64_t gps_sec, int gps_usec,
                          const struct timespec *rx_ts) {
    if (!shm || !rx_ts) {
        return;
    }
    /* Basic sanity check: timestamp after 2023-11-14 and valid microseconds */
    if (gps_sec < 1700000000LL || gps_usec < 0 || gps_usec >= 1000000) {
        return;
    }
    /* Never feed duplicate timestamps (protects against cached mmcli sentences) */
    if (gps_sec == gps->last_fed_gps_sec && gps_usec == gps->last_fed_gps_usec) {
        return;
    }

    shm->mode = 1;
    shm->valid = 0;
    __sync_synchronize();
    shm->count++;
    __sync_synchronize();

    shm->clockTimeStampSec = (time_t)gps_sec;
    shm->clockTimeStampUSec = gps_usec;
    shm->clockTimeStampNSec = (unsigned)gps_usec * 1000U;
    shm->receiveTimeStampSec = rx_ts->tv_sec;
    shm->receiveTimeStampUSec = (int)(rx_ts->tv_nsec / 1000L);
    shm->receiveTimeStampNSec = (unsigned)rx_ts->tv_nsec;
    shm->leap = 0;
    shm->precision = -1; /* ~0.5s NMEA jitter */

    __sync_synchronize();
    shm->count++;
    shm->valid = 1;
    __sync_synchronize();

    gps->last_fed_gps_sec = gps_sec;
    gps->last_fed_gps_usec = gps_usec;
    gps->shm_updates++;
}

/* ---------- Subprocess execution (no shell, non-blocking poll timeout) ---------- */

static int run_cmd_capture(const char *const argv[], char *out, size_t cap, int timeout_ms) {
    if (out && cap > 0) {
        out[0] = '\0';
    }
    int pipefd[2];
    if (pipe(pipefd) != 0) {
        return -1;
    }

    pid_t pid = fork();
    if (pid < 0) {
        close(pipefd[0]);
        close(pipefd[1]);
        return -1;
    }

    if (pid == 0) {
        /* Child */
        close(pipefd[0]);
        dup2(pipefd[1], STDOUT_FILENO);
        int devnull = open("/dev/null", O_WRONLY);
        if (devnull >= 0) {
            dup2(devnull, STDERR_FILENO);
            close(devnull);
        }
        close(pipefd[1]);
        execv(argv[0], (char *const *)argv);
        _exit(127);
    }

    close(pipefd[1]);
    int flags = fcntl(pipefd[0], F_GETFL, 0);
    if (flags >= 0) {
        fcntl(pipefd[0], F_SETFL, flags | O_NONBLOCK);
    }

    size_t total = 0;
    int64_t deadline = mono_ms() + timeout_ms;
    bool eof = false;

    while (!eof) {
        int64_t rem = deadline - mono_ms();
        if (rem <= 0) {
            kill(pid, SIGKILL);
            break;
        }
        struct pollfd pfd;
        pfd.fd = pipefd[0];
        pfd.events = POLLIN;
        pfd.revents = 0;

        int rc = poll(&pfd, 1, (int)(rem > 250 ? 250 : rem));
        if (rc < 0) {
            if (errno == EINTR) {
                continue;
            }
            break;
        }
        if (rc == 0) {
            continue;
        }
        if (pfd.revents & (POLLIN | POLLHUP)) {
            char tmp[512];
            for (;;) {
                ssize_t n = read(pipefd[0], tmp, sizeof(tmp));
                if (n > 0) {
                    if (out && cap > 1 && total < cap - 1) {
                        size_t avail = (cap - 1) - total;
                        size_t copy = (size_t)n < avail ? (size_t)n : avail;
                        memcpy(out + total, tmp, copy);
                        total += copy;
                    }
                } else if (n == 0) {
                    eof = true;
                    break;
                } else {
                    if (errno == EAGAIN || errno == EWOULDBLOCK) {
                        break;
                    }
                    eof = true;
                    break;
                }
            }
        }
    }

    close(pipefd[0]);
    if (out && cap > 0) {
        out[total] = '\0';
    }

    int status = 0;
    waitpid(pid, &status, 0);
    if (WIFEXITED(status)) {
        return WEXITSTATUS(status);
    }
    return -1;
}

/* ---------- NMEA-0183 Parser ---------- */

static int hex_val(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    return -1;
}

static int split_csv(char *s, char **fields, int max_fields) {
    int count = 0;
    if (!s || max_fields <= 0) {
        return 0;
    }
    fields[count++] = s;
    for (char *p = s; *p && count < max_fields; p++) {
        if (*p == ',') {
            *p = '\0';
            fields[count++] = p + 1;
        }
    }
    return count;
}

static bool parse_nmea_coord(const char *val, const char *hemi, bool is_lon, double *out) {
    if (!val || !val[0] || !hemi || !hemi[0]) {
        return false;
    }
    char *end = NULL;
    double raw = strtod(val, &end);
    if (end == val) {
        return false;
    }
    int deg = (int)(raw / 100.0);
    double mins = raw - (double)deg * 100.0;
    double dec = (double)deg + mins / 60.0;
    char h = (char)toupper((unsigned char)hemi[0]);
    if (is_lon) {
        if (h == 'W') dec = -dec;
        else if (h != 'E') return false;
        if (dec < -180.0 || dec > 180.0) return false;
    } else {
        if (h == 'S') dec = -dec;
        else if (h != 'N') return false;
        if (dec < -90.0 || dec > 90.0) return false;
    }
    *out = dec;
    return true;
}

static bool parse_nmea_time(const char *s, int *hour, int *min, int *sec, int *usec) {
    if (!s || strlen(s) < 6) {
        return false;
    }
    for (int i = 0; i < 6; i++) {
        if (!isdigit((unsigned char)s[i])) {
            return false;
        }
    }
    int hh = (s[0] - '0') * 10 + (s[1] - '0');
    int mm = (s[2] - '0') * 10 + (s[3] - '0');
    int ss = (s[4] - '0') * 10 + (s[5] - '0');
    if (hh > 23 || mm > 59 || ss > 60) {
        return false;
    }
    int us = 0;
    if (s[6] == '.') {
        int mult = 100000;
        for (const char *p = s + 7; *p && isdigit((unsigned char)*p) && mult >= 1; p++) {
            us += (*p - '0') * mult;
            mult /= 10;
        }
    }
    *hour = hh;
    *min = mm;
    *sec = ss;
    *usec = us;
    return true;
}

static bool parse_nmea_date(const char *s, int *year, int *month, int *day) {
    if (!s || strlen(s) != 6) {
        return false;
    }
    for (int i = 0; i < 6; i++) {
        if (!isdigit((unsigned char)s[i])) {
            return false;
        }
    }
    int dd = (s[0] - '0') * 10 + (s[1] - '0');
    int mm = (s[2] - '0') * 10 + (s[3] - '0');
    int yy = (s[4] - '0') * 10 + (s[5] - '0');
    if (dd < 1 || dd > 31 || mm < 1 || mm > 12) {
        return false;
    }
    *day = dd;
    *month = mm;
    *year = 2000 + yy;
    return true;
}

static bool parse_double_opt(const char *s, double *out) {
    if (!s || !s[0]) {
        return false;
    }
    char *end = NULL;
    double v = strtod(s, &end);
    if (end == s) {
        return false;
    }
    *out = v;
    return true;
}

static bool parse_nmea_sentence(const char *raw_line, gps_state_t *gps,
                                struct shmTime *shm, const struct timespec *rx_ts,
                                bool from_serial) {
    const char *start = strchr(raw_line, '$');
    if (!start) {
        return false;
    }
    const char *star = strchr(start + 1, '*');
    if (!star || !star[1] || !star[2]) {
        return false;
    }
    int hi = hex_val(star[1]);
    int lo = hex_val(star[2]);
    if (hi < 0 || lo < 0) {
        return false;
    }
    uint8_t expected = (uint8_t)((hi << 4) | lo);
    uint8_t calc = 0;
    for (const char *p = start + 1; p < star; p++) {
        calc ^= (uint8_t)(*p);
    }
    if (calc != expected) {
        return false;
    }

    size_t body_len = (size_t)(star - (start + 1));
    if (body_len < 5 || body_len >= LINE_BUF_SIZE) {
        return false;
    }

    char body[LINE_BUF_SIZE];
    memcpy(body, start + 1, body_len);
    body[body_len] = '\0';

    char *f[24];
    int nf = split_csv(body, f, 24);
    if (nf < 2 || strlen(f[0]) < 5) {
        return false;
    }

    int64_t now = mono_ms();
    gps->present = true;
    gps->nmea_active = true;
    gps->sentence_count++;
    gps->last_nmea_mono_ms = now;
    if (from_serial) {
        gps->last_serial_nmea_mono_ms = now;
        snprintf(gps->source, sizeof(gps->source), "serial");
    } else if (now - gps->last_serial_nmea_mono_ms > 5000) {
        snprintf(gps->source, sizeof(gps->source), "mmcli");
    }

    const char *talker = f[0];          /* e.g. GPGGA -> GP */
    const char *type = f[0] + 2;        /* e.g. GGA, RMC, GSA, GSV, VTG */

    if (strcmp(type, "GGA") == 0 && nf >= 10) {
        int qual = atoi(f[6]);
        int sats = atoi(f[7]);
        if (sats >= 0 && sats <= 99) {
            gps->sats_used = sats;
        }
        double hdop = 0.0;
        if (parse_double_opt(f[8], &hdop) && hdop > 0.0 && hdop < 100.0) {
            gps->hdop = hdop;
            gps->has_hdop = true;
        }
        if (qual >= 1) {
            gps->fix = true;
            gps->last_fix_mono_ms = now;
            if (strcmp(gps->fix_mode, "no-fix") == 0) {
                snprintf(gps->fix_mode, sizeof(gps->fix_mode), "3d");
            }
            double lat = 0.0, lon = 0.0, alt = 0.0;
            if (parse_nmea_coord(f[2], f[3], false, &lat)) {
                gps->lat = lat;
                gps->has_lat = true;
            }
            if (parse_nmea_coord(f[4], f[5], true, &lon)) {
                gps->lon = lon;
                gps->has_lon = true;
            }
            if (parse_double_opt(f[9], &alt)) {
                gps->alt_m = alt;
                gps->has_alt = true;
            }

            int hh = 0, mm = 0, ss = 0, us = 0;
            if (parse_nmea_time(f[1], &hh, &mm, &ss, &us) &&
                gps->has_date && (now - gps->last_date_mono_ms) < 60000) {
                snprintf(gps->utc_time, sizeof(gps->utc_time),
                         "%04d-%02d-%02dT%02d:%02d:%02dZ",
                         gps->year, gps->month, gps->day, hh, mm, ss);
                int64_t epoch = utc_to_epoch(gps->year, gps->month, gps->day, hh, mm, ss);
                if (epoch > 0) {
                    feed_ntp_shm0(shm, gps, epoch, us, rx_ts);
                }
            }
        } else {
            gps->fix = false;
            snprintf(gps->fix_mode, sizeof(gps->fix_mode), "no-fix");
            gps->has_lat = false;
            gps->has_lon = false;
            gps->has_alt = false;
        }
    } else if (strcmp(type, "RMC") == 0 && nf >= 10) {
        bool active = (f[2][0] == 'A' || f[2][0] == 'a');
        int hh = 0, mm = 0, ss = 0, us = 0;
        int yr = 0, mo = 0, dy = 0;
        bool ok_time = parse_nmea_time(f[1], &hh, &mm, &ss, &us);
        bool ok_date = parse_nmea_date(f[9], &yr, &mo, &dy);

        if (ok_date) {
            gps->year = yr;
            gps->month = mo;
            gps->day = dy;
            gps->has_date = true;
            gps->last_date_mono_ms = now;
        }
        if (ok_time && ok_date) {
            snprintf(gps->utc_time, sizeof(gps->utc_time),
                     "%04d-%02d-%02dT%02d:%02d:%02dZ",
                     yr, mo, dy, hh, mm, ss);
        }

        if (active) {
            gps->fix = true;
            gps->last_fix_mono_ms = now;
            if (strcmp(gps->fix_mode, "no-fix") == 0) {
                snprintf(gps->fix_mode, sizeof(gps->fix_mode), "3d");
            }
            double lat = 0.0, lon = 0.0, knots = 0.0, course = 0.0;
            if (parse_nmea_coord(f[3], f[4], false, &lat)) {
                gps->lat = lat;
                gps->has_lat = true;
            }
            if (parse_nmea_coord(f[5], f[6], true, &lon)) {
                gps->lon = lon;
                gps->has_lon = true;
            }
            if (parse_double_opt(f[7], &knots) && knots >= 0.0) {
                gps->speed_kmh = knots * 1.852;
                gps->has_speed = true;
            }
            if (parse_double_opt(f[8], &course) && course >= 0.0 && course <= 360.0) {
                gps->course_deg = course;
                gps->has_course = true;
            }
            if (ok_time && ok_date) {
                int64_t epoch = utc_to_epoch(yr, mo, dy, hh, mm, ss);
                if (epoch > 0) {
                    feed_ntp_shm0(shm, gps, epoch, us, rx_ts);
                }
            }
        } else {
            gps->fix = false;
            snprintf(gps->fix_mode, sizeof(gps->fix_mode), "no-fix");
            gps->has_lat = false;
            gps->has_lon = false;
            gps->has_speed = false;
            gps->has_course = false;
        }
    } else if (strcmp(type, "GSA") == 0 && nf >= 17) {
        int mode = atoi(f[2]);
        if (mode == 3) {
            snprintf(gps->fix_mode, sizeof(gps->fix_mode), "3d");
        } else if (mode == 2) {
            snprintf(gps->fix_mode, sizeof(gps->fix_mode), "2d");
        } else {
            snprintf(gps->fix_mode, sizeof(gps->fix_mode), "no-fix");
        }
        double pdop = 0.0, hdop = 0.0;
        if (parse_double_opt(f[15], &pdop) && pdop > 0.0 && pdop < 100.0) {
            gps->pdop = pdop;
            gps->has_pdop = true;
        } else if (mode <= 1) {
            gps->has_pdop = false;
        }
        if (parse_double_opt(f[16], &hdop) && hdop > 0.0 && hdop < 100.0) {
            gps->hdop = hdop;
            gps->has_hdop = true;
        } else if (mode <= 1) {
            gps->has_hdop = false;
        }
    } else if (strcmp(type, "GSV") == 0 && nf >= 4) {
        int in_view = atoi(f[3]);
        if (in_view >= 0 && in_view <= 64) {
            if (strncmp(talker, "GP", 2) == 0) {
                gps->sats_gps = in_view;
            } else if (strncmp(talker, "GL", 2) == 0) {
                gps->sats_glonass = in_view;
            } else if (strncmp(talker, "GB", 2) == 0 || strncmp(talker, "BD", 2) == 0) {
                gps->sats_beidou = in_view;
            } else if (strncmp(talker, "GA", 2) == 0) {
                gps->sats_galileo = in_view;
            }
        }
    } else if (strcmp(type, "VTG") == 0 && nf >= 8) {
        double course = 0.0, kmh = 0.0;
        if (gps->fix) {
            if (parse_double_opt(f[1], &course) && course >= 0.0 && course <= 360.0) {
                gps->course_deg = course;
                gps->has_course = true;
            }
            if (parse_double_opt(f[7], &kmh) && kmh >= 0.0) {
                gps->speed_kmh = kmh;
                gps->has_speed = true;
            }
        }
    }

    return true;
}

/* ---------- Serial NMEA Port ---------- */

static int open_serial_nmea(const char *dev) {
    int fd = open(dev, O_RDWR | O_NOCTTY | O_NONBLOCK);
    if (fd < 0) {
        return -1;
    }

    struct termios tio;
    if (tcgetattr(fd, &tio) == 0) {
        tio.c_iflag &= (tcflag_t)~(IGNBRK | BRKINT | PARMRK | ISTRIP | INLCR | IGNCR | ICRNL | IXON);
        tio.c_oflag &= (tcflag_t)~OPOST;
        tio.c_lflag &= (tcflag_t)~(ECHO | ECHONL | ICANON | ISIG | IEXTEN);
        tio.c_cflag &= (tcflag_t)~(CSIZE | PARENB);
        tio.c_cflag |= (CS8 | CREAD | CLOCAL);
        tio.c_cc[VMIN] = 0;
        tio.c_cc[VTIME] = 0;
        cfsetispeed(&tio, B115200);
        cfsetospeed(&tio, B115200);
        tcsetattr(fd, TCSANOW, &tio);
    }

    static const char start_cmd[] = "$GPS_START\r\n";
    ssize_t wr = write(fd, start_cmd, sizeof(start_cmd) - 1);
    (void)wr;
    return fd;
}

/* ---------- ModemManager Fallback ---------- */

static void ensure_mmcli_gps_enabled(void) {
    if (access("/usr/bin/mmcli", X_OK) != 0) {
        return;
    }
    char discard[256];
    const char *argv1[] = {"/usr/bin/mmcli", "-m", "any", "--location-enable-gps-raw", NULL};
    const char *argv2[] = {"/usr/bin/mmcli", "-m", "any", "--location-enable-gps-nmea", NULL};
    const char *argv3[] = {"/usr/bin/mmcli", "-m", "any", "--location-set-gps-refresh-rate=1", NULL};
    run_cmd_capture(argv1, discard, sizeof(discard), 2500);
    run_cmd_capture(argv2, discard, sizeof(discard), 2500);
    run_cmd_capture(argv3, discard, sizeof(discard), 2500);
}

static bool poll_mmcli_location(gps_state_t *gps, struct shmTime *shm) {
    if (access("/usr/bin/mmcli", X_OK) != 0) {
        return false;
    }
    char buf[CMD_BUF_SIZE];
    const char *argv[] = {"/usr/bin/mmcli", "-m", "any", "--location-get", NULL};
    int rc = run_cmd_capture(argv, buf, sizeof(buf), 2500);
    if (rc != 0 || !buf[0]) {
        return false;
    }

    struct timespec rx_ts;
    clock_gettime(CLOCK_REALTIME, &rx_ts);

    bool got_nmea = false;
    char *save = NULL;
    char *line = strtok_r(buf, "\r\n", &save);
    while (line) {
        if (strchr(line, '$') && strchr(line, '*')) {
            if (parse_nmea_sentence(line, gps, shm, &rx_ts, false)) {
                got_nmea = true;
            }
        }
        line = strtok_r(NULL, "\r\n", &save);
    }
    return got_nmea;
}

/* ---------- Chrony NTP Telemetry ---------- */

static bool check_udp_port_123_in_file(const char *proc_path) {
    int fd = open(proc_path, O_RDONLY);
    if (fd < 0) {
        return false;
    }
    char buf[4096];
    ssize_t n = read(fd, buf, sizeof(buf) - 1);
    close(fd);
    if (n <= 0) {
        return false;
    }
    buf[n] = '\0';
    /* Look for ":007B " (port 123 = 0x007B) in local_address column */
    return strstr(buf, ":007B ") != NULL;
}

static bool is_ntp_port_123_listening(void) {
    return check_udp_port_123_in_file("/proc/net/udp") ||
           check_udp_port_123_in_file("/proc/net/udp6");
}

static void decode_refid(const char *hex_id, const char *ref_src,
                         char *out_id, size_t id_cap,
                         char *out_src, size_t src_cap) {
    if (!hex_id || !hex_id[0]) {
        snprintf(out_id, id_cap, "NONE");
        snprintf(out_src, src_cap, "%s", (ref_src && ref_src[0]) ? ref_src : "Unsynchronised");
        return;
    }
    if (strcmp(hex_id, "7F7F0101") == 0) {
        snprintf(out_id, id_cap, "LOCAL");
        snprintf(out_src, src_cap, "%s", (ref_src && ref_src[0]) ? ref_src : "Local Clock");
        return;
    }
    if (strcmp(hex_id, "00000000") == 0) {
        snprintf(out_id, id_cap, "NONE");
        snprintf(out_src, src_cap, "Unsynchronised");
        return;
    }

    /* Check if 8-hex-char RefID is an ASCII refclock ID like 47505300 ("GPS") */
    if (strlen(hex_id) == 8) {
        char ascii[5] = {0, 0, 0, 0, 0};
        bool all_ascii = true;
        bool seen_nul = false;
        int len = 0;
        for (int i = 0; i < 4; i++) {
            int hi = hex_val(hex_id[i * 2]);
            int lo = hex_val(hex_id[i * 2 + 1]);
            if (hi < 0 || lo < 0) {
                all_ascii = false;
                break;
            }
            unsigned char b = (unsigned char)((hi << 4) | lo);
            if (b == 0) {
                seen_nul = true;
            } else if (!seen_nul && b >= 0x20U && b <= 0x7EU && (isalnum(b) || b == '-' || b == '_')) {
                ascii[len++] = (char)b;
            } else {
                all_ascii = false;
                break;
            }
        }
        /* Only treat as ASCII refclock ID if ref_src is empty, equals ascii, or matches known refclock */
        if (all_ascii && len >= 2 && (!ref_src || !ref_src[0] || strcmp(ref_src, ascii) == 0)) {
            snprintf(out_id, id_cap, "%s", ascii);
            if (strcmp(ascii, "GPS") == 0) {
                snprintf(out_src, src_cap, "GPS (SHM 0)");
            } else {
                snprintf(out_src, src_cap, "%s", ascii);
            }
            return;
        }
    }

    snprintf(out_id, id_cap, "%s", hex_id);
    snprintf(out_src, src_cap, "%s", (ref_src && ref_src[0]) ? ref_src : hex_id);
}

static void poll_chrony(ntp_state_t *ntp) {
    memset(ntp, 0, sizeof(*ntp));
    ntp->port = 123;
    snprintf(ntp->ref_id, sizeof(ntp->ref_id), "NONE");
    snprintf(ntp->ref_source, sizeof(ntp->ref_source), "Unavailable");
    snprintf(ntp->leap_status, sizeof(ntp->leap_status), "Not synchronised");

    if (access("/usr/bin/chronyc", X_OK) != 0) {
        return;
    }

    char track_buf[1024];
    const char *argv_t[] = {"/usr/bin/chronyc", "-c", "tracking", NULL};
    int rc_t = run_cmd_capture(argv_t, track_buf, sizeof(track_buf), 2000);

    bool port123 = is_ntp_port_123_listening();
    if (rc_t != 0 || !track_buf[0]) {
        ntp->present = true;
        ntp->server_active = port123;
        return;
    }

    ntp->present = true;
    ntp->server_active = port123;

    /* Strip trailing newline */
    char *nl = strpbrk(track_buf, "\r\n");
    if (nl) *nl = '\0';

    char *tf[20];
    int ntf = split_csv(track_buf, tf, 20);
    if (ntf >= 14) {
        decode_refid(tf[0], tf[1], ntp->ref_id, sizeof(ntp->ref_id),
                     ntp->ref_source, sizeof(ntp->ref_source));
        ntp->stratum = atoi(tf[2]);
        double v = 0.0;
        if (parse_double_opt(tf[4], &v)) ntp->offset_ms = clamp_neg_zero(v * 1000.0, 0.0005);
        if (parse_double_opt(tf[5], &v)) ntp->last_offset_ms = clamp_neg_zero(v * 1000.0, 0.0005);
        if (parse_double_opt(tf[10], &v)) ntp->root_delay_ms = clamp_neg_zero(v * 1000.0, 0.0005);
        if (parse_double_opt(tf[11], &v)) ntp->root_dispersion_ms = clamp_neg_zero(v * 1000.0, 0.0005);
        if (tf[13][0]) {
            snprintf(ntp->leap_status, sizeof(ntp->leap_status), "%s", tf[13]);
        }
        ntp->is_stratum1 = (ntp->stratum == 1);
        ntp->gps_locked = (strcmp(ntp->ref_id, "GPS") == 0);
    }

    char src_buf[CMD_BUF_SIZE];
    const char *argv_s[] = {"/usr/bin/chronyc", "-c", "sources", NULL};
    int rc_s = run_cmd_capture(argv_s, src_buf, sizeof(src_buf), 2000);
    if (rc_s == 0 && src_buf[0]) {
        char *save = NULL;
        char *line = strtok_r(src_buf, "\r\n", &save);
        while (line && ntp->source_count < MAX_NTP_SOURCES) {
            char *sf[16];
            int nsf = split_csv(line, sf, 16);
            if (nsf >= 10) {
                ntp_source_t *s = &ntp->sources[ntp->source_count++];
                snprintf(s->mode, sizeof(s->mode), "%s", sf[0]);
                snprintf(s->state, sizeof(s->state), "%s", sf[1]);
                snprintf(s->name, sizeof(s->name), "%s", sf[2]);
                s->stratum = atoi(sf[3]);
                s->poll = atoi(sf[4]);
                s->reach = atoi(sf[5]);

                unsigned long long lrx = strtoull(sf[6], NULL, 10);
                if (lrx >= 4294967295ULL) {
                    s->has_last_rx = false;
                    s->last_rx = -1;
                } else {
                    s->has_last_rx = true;
                    s->last_rx = (int64_t)lrx;
                }

                double off = 0.0;
                if (parse_double_opt(sf[7], &off)) {
                    s->offset_ms = clamp_neg_zero(off * 1000.0, 0.0005);
                } else {
                    s->offset_ms = 0.0;
                }

                if (strcmp(s->name, "GPS") == 0 && strcmp(s->state, "*") == 0) {
                    ntp->gps_locked = true;
                }
            }
            line = strtok_r(NULL, "\r\n", &save);
        }
    }
}

/* ---------- JSON Snapshots ---------- */

static void write_gps_json(const char *path, gps_state_t *gps) {
    int64_t now = mono_ms();
    if (gps->last_nmea_mono_ms > 0 && (now - gps->last_nmea_mono_ms) > 15000) {
        gps->nmea_active = false;
    }
    if (gps->fix && gps->last_fix_mono_ms > 0 && (now - gps->last_fix_mono_ms) > 15000) {
        gps->fix = false;
        snprintf(gps->fix_mode, sizeof(gps->fix_mode), "no-fix");
        gps->has_lat = false;
        gps->has_lon = false;
        gps->has_alt = false;
        gps->has_speed = false;
        gps->has_course = false;
    }

    int sats_in_view = gps->sats_gps + gps->sats_glonass + gps->sats_beidou + gps->sats_galileo;
    char status_note[256];
    if (gps->fix) {
        snprintf(status_note, sizeof(status_note),
                 "GNSS %s fix locked (%d satellites used; feeding NTP SHM 0)",
                 strcmp(gps->fix_mode, "2d") == 0 ? "2D" : "3D",
                 gps->sats_used);
    } else if (gps->nmea_active && sats_in_view > 0) {
        snprintf(status_note, sizeof(status_note),
                 "Acquiring GNSS fix (%d satellites in view via %s)",
                 sats_in_view, gps->source);
    } else if (gps->nmea_active) {
        snprintf(status_note, sizeof(status_note),
                 "EM7430 GNSS active via %s — searching for satellites (0 in view; passive antenna / indoor sky view)",
                 gps->source);
    } else {
        snprintf(status_note, sizeof(status_note),
                 "Waiting for GNSS NMEA stream on %s or ModemManager",
                 gps->device);
    }

    char lat_s[32], lon_s[32], alt_s[32], spd_s[32], crs_s[32], hdop_s[32], pdop_s[32];
    if (gps->has_lat) snprintf(lat_s, sizeof(lat_s), "%.6f", clamp_neg_zero(gps->lat, 0.0000005));
    else snprintf(lat_s, sizeof(lat_s), "null");

    if (gps->has_lon) snprintf(lon_s, sizeof(lon_s), "%.6f", clamp_neg_zero(gps->lon, 0.0000005));
    else snprintf(lon_s, sizeof(lon_s), "null");

    if (gps->has_alt) snprintf(alt_s, sizeof(alt_s), "%.1f", clamp_neg_zero(gps->alt_m, 0.05));
    else snprintf(alt_s, sizeof(alt_s), "null");

    if (gps->has_speed) snprintf(spd_s, sizeof(spd_s), "%.1f", clamp_neg_zero(gps->speed_kmh, 0.05));
    else snprintf(spd_s, sizeof(spd_s), "null");

    if (gps->has_course) snprintf(crs_s, sizeof(crs_s), "%.1f", clamp_neg_zero(gps->course_deg, 0.05));
    else snprintf(crs_s, sizeof(crs_s), "null");

    if (gps->has_hdop) snprintf(hdop_s, sizeof(hdop_s), "%.2f", gps->hdop);
    else snprintf(hdop_s, sizeof(hdop_s), "null");

    if (gps->has_pdop) snprintf(pdop_s, sizeof(pdop_s), "%.2f", gps->pdop);
    else snprintf(pdop_s, sizeof(pdop_s), "null");

    char esc_dev[256], esc_note[512], esc_utc[64], esc_src[64];
    json_escape(esc_dev, sizeof(esc_dev), gps->device);
    json_escape(esc_note, sizeof(esc_note), status_note);
    json_escape(esc_utc, sizeof(esc_utc), gps->utc_time);
    json_escape(esc_src, sizeof(esc_src), gps->source);

    char updated_at[16];
    format_local_hms(updated_at, sizeof(updated_at));

    char json[2048];
    int n = snprintf(
        json, sizeof(json),
        "{\"present\":%s,\"fix\":%s,\"fixMode\":\"%s\","
        "\"lat\":%s,\"lon\":%s,\"altitudeM\":%s,"
        "\"speedKmh\":%s,\"courseDeg\":%s,"
        "\"hdop\":%s,\"pdop\":%s,"
        "\"satellitesUsed\":%d,\"satellitesInView\":%d,"
        "\"constellations\":{\"gps\":%d,\"glonass\":%d,\"beidou\":%d,\"galileo\":%d},"
        "\"utcTime\":\"%s\",\"nmeaActive\":%s,\"sentenceCount\":%llu,"
        "\"shmActive\":%s,\"shmUpdates\":%llu,"
        "\"device\":\"%s\",\"source\":\"%s\",\"statusNote\":\"%s\","
        "\"engine\":\"ftlc-c23\",\"updatedAt\":\"%s\"}\n",
        gps->present ? "true" : "false",
        gps->fix ? "true" : "false",
        gps->fix_mode,
        lat_s, lon_s, alt_s,
        spd_s, crs_s,
        hdop_s, pdop_s,
        gps->sats_used, sats_in_view,
        gps->sats_gps, gps->sats_glonass, gps->sats_beidou, gps->sats_galileo,
        esc_utc,
        gps->nmea_active ? "true" : "false",
        (unsigned long long)gps->sentence_count,
        gps->shm_attached ? "true" : "false",
        (unsigned long long)gps->shm_updates,
        esc_dev, esc_src, esc_note,
        updated_at
    );

    if (n > 0 && (size_t)n < sizeof(json)) {
        write_file_atomic(path, json, (size_t)n);
    }
}

static void write_ntp_json(const char *path, const ntp_state_t *ntp) {
    char esc_refid[64], esc_refsrc[256], esc_leap[96];
    json_escape(esc_refid, sizeof(esc_refid), ntp->ref_id);
    json_escape(esc_refsrc, sizeof(esc_refsrc), ntp->ref_source);
    json_escape(esc_leap, sizeof(esc_leap), ntp->leap_status);

    char updated_at[16];
    format_local_hms(updated_at, sizeof(updated_at));

    char json[8192];
    size_t pos = 0;
    int n = snprintf(
        json + pos, sizeof(json) - pos,
        "{\"present\":%s,\"serverActive\":%s,\"port\":%d,"
        "\"stratum\":%d,\"isStratum1\":%s,\"gpsLocked\":%s,"
        "\"refId\":\"%s\",\"refSource\":\"%s\","
        "\"offsetMs\":%.3f,\"rootDelayMs\":%.3f,"
        "\"rootDispersionMs\":%.3f,\"lastOffsetMs\":%.3f,"
        "\"leapStatus\":\"%s\",\"sources\":[",
        ntp->present ? "true" : "false",
        ntp->server_active ? "true" : "false",
        ntp->port,
        ntp->stratum,
        ntp->is_stratum1 ? "true" : "false",
        ntp->gps_locked ? "true" : "false",
        esc_refid, esc_refsrc,
        ntp->offset_ms, ntp->root_delay_ms,
        ntp->root_dispersion_ms, ntp->last_offset_ms,
        esc_leap
    );
    if (n <= 0 || (size_t)n >= sizeof(json) - pos) {
        return;
    }
    pos += (size_t)n;

    for (int i = 0; i < ntp->source_count; i++) {
        const ntp_source_t *s = &ntp->sources[i];
        char esc_mode[16], esc_state[16], esc_name[192];
        json_escape(esc_mode, sizeof(esc_mode), s->mode);
        json_escape(esc_state, sizeof(esc_state), s->state);
        json_escape(esc_name, sizeof(esc_name), s->name);

        char lrx_s[32];
        if (s->has_last_rx) {
            snprintf(lrx_s, sizeof(lrx_s), "%lld", (long long)s->last_rx);
        } else {
            snprintf(lrx_s, sizeof(lrx_s), "null");
        }

        n = snprintf(
            json + pos, sizeof(json) - pos,
            "%s{\"mode\":\"%s\",\"state\":\"%s\",\"name\":\"%s\","
            "\"stratum\":%d,\"poll\":%d,\"reach\":%d,\"lastRx\":%s,\"offsetMs\":%.3f}",
            i > 0 ? "," : "",
            esc_mode, esc_state, esc_name,
            s->stratum, s->poll, s->reach, lrx_s, s->offset_ms
        );
        if (n <= 0 || (size_t)n >= sizeof(json) - pos) {
            return;
        }
        pos += (size_t)n;
    }

    n = snprintf(
        json + pos, sizeof(json) - pos,
        "],\"engine\":\"ftlc-c23\",\"updatedAt\":\"%s\"}\n",
        updated_at
    );
    if (n <= 0 || (size_t)n >= sizeof(json) - pos) {
        return;
    }
    pos += (size_t)n;

    write_file_atomic(path, json, pos);
}

/* ---------- Main Daemon Loop ---------- */

int main(int argc, char **argv) {
    const char *device = DEFAULT_DEVICE;
    const char *gps_json_path = DEFAULT_GPS_JSON;
    const char *ntp_json_path = DEFAULT_NTP_JSON;
    bool run_once = false;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--device") == 0 && i + 1 < argc) {
            device = argv[++i];
        } else if (strcmp(argv[i], "--gps-json") == 0 && i + 1 < argc) {
            gps_json_path = argv[++i];
        } else if (strcmp(argv[i], "--ntp-json") == 0 && i + 1 < argc) {
            ntp_json_path = argv[++i];
        } else if (strcmp(argv[i], "--once") == 0) {
            run_once = true;
        }
    }

    signal(SIGTERM, handle_signal);
    signal(SIGINT, handle_signal);
    signal(SIGPIPE, SIG_IGN);

    gps_state_t gps;
    memset(&gps, 0, sizeof(gps));
    gps.present = (access(device, F_OK) == 0 || access("/usr/bin/mmcli", X_OK) == 0);
    snprintf(gps.fix_mode, sizeof(gps.fix_mode), "no-fix");
    snprintf(gps.device, sizeof(gps.device), "%s", device);
    snprintf(gps.source, sizeof(gps.source), "none");
    gps.last_fed_gps_sec = -1;
    gps.last_fed_gps_usec = -1;

    struct shmTime *shm = attach_ntp_shm0();
    gps.shm_attached = (shm != NULL);

    ntp_state_t ntp;
    memset(&ntp, 0, sizeof(ntp));

    int serial_fd = open_serial_nmea(device);
    int64_t last_open_try_ms = mono_ms();
    int64_t last_mmcli_poll_ms = 0;
    int64_t last_mmcli_enable_ms = 0;
    int64_t last_gps_write_ms = 0;
    int64_t last_ntp_poll_ms = 0;

    char line_buf[LINE_BUF_SIZE];
    size_t line_len = 0;

    /* Initial synchronous poll so JSON snapshots exist immediately on startup */
    if (!poll_mmcli_location(&gps, shm)) {
        ensure_mmcli_gps_enabled();
        last_mmcli_enable_ms = mono_ms();
        poll_mmcli_location(&gps, shm);
    }
    last_mmcli_poll_ms = mono_ms();

    poll_chrony(&ntp);
    last_ntp_poll_ms = mono_ms();

    write_gps_json(gps_json_path, &gps);
    write_ntp_json(ntp_json_path, &ntp);
    last_gps_write_ms = mono_ms();

    if (run_once) {
        if (serial_fd >= 0) close(serial_fd);
        if (shm) shmdt(shm);
        return 0;
    }

    while (!g_stop) {
        int64_t now = mono_ms();

        /* Lazy SHM retry if initial attach failed */
        if (!shm && (now - last_open_try_ms) >= 5000) {
            shm = attach_ntp_shm0();
            gps.shm_attached = (shm != NULL);
        }

        /* Reopen serial port if disconnected */
        if (serial_fd < 0 && (now - last_open_try_ms) >= 5000) {
            serial_fd = open_serial_nmea(device);
            last_open_try_ms = now;
            if (serial_fd >= 0) {
                gps.present = true;
                line_len = 0;
            }
        }

        /* Poll serial NMEA stream (250ms tick) */
        if (serial_fd >= 0) {
            struct pollfd pfd;
            pfd.fd = serial_fd;
            pfd.events = POLLIN;
            pfd.revents = 0;

            int rc = poll(&pfd, 1, 250);
            if (rc > 0) {
                if (pfd.revents & (POLLERR | POLLHUP | POLLNVAL)) {
                    close(serial_fd);
                    serial_fd = -1;
                    line_len = 0;
                } else if (pfd.revents & POLLIN) {
                    char rbuf[256];
                    ssize_t n = read(serial_fd, rbuf, sizeof(rbuf));
                    if (n > 0) {
                        struct timespec rx_ts;
                        clock_gettime(CLOCK_REALTIME, &rx_ts);
                        for (ssize_t i = 0; i < n; i++) {
                            char c = rbuf[i];
                            if (c == '\r' || c == '\n') {
                                if (line_len > 0) {
                                    line_buf[line_len] = '\0';
                                    parse_nmea_sentence(line_buf, &gps, shm, &rx_ts, true);
                                    line_len = 0;
                                }
                            } else if (line_len + 1 < sizeof(line_buf)) {
                                line_buf[line_len++] = c;
                            } else {
                                line_len = 0;
                            }
                        }
                    } else if (n == 0 || (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR)) {
                        close(serial_fd);
                        serial_fd = -1;
                        line_len = 0;
                    }
                }
            }
        } else {
            struct timespec slp = {0, 250000000L};
            nanosleep(&slp, NULL);
        }

        now = mono_ms();

        /* Fallback to mmcli --location-get every 5s when serial port yields no NMEA */
        if ((now - gps.last_serial_nmea_mono_ms) >= 5000 &&
            (now - last_mmcli_poll_ms) >= 5000) {
            bool got = poll_mmcli_location(&gps, shm);
            last_mmcli_poll_ms = now;
            if (!got && (now - last_mmcli_enable_ms) >= 60000) {
                ensure_mmcli_gps_enabled();
                last_mmcli_enable_ms = now;
            }
        }

        /* Write /tmp/dashboard-gps.json every 1s */
        if ((now - last_gps_write_ms) >= 1000) {
            write_gps_json(gps_json_path, &gps);
            last_gps_write_ms = now;
        }

        /* Poll chronyc & write /tmp/dashboard-ntp.json every 5s */
        if ((now - last_ntp_poll_ms) >= 5000) {
            poll_chrony(&ntp);
            write_ntp_json(ntp_json_path, &ntp);
            last_ntp_poll_ms = now;
        }
    }

    if (serial_fd >= 0) {
        close(serial_fd);
    }
    if (shm) {
        shmdt(shm);
    }
    return 0;
}
