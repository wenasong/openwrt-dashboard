/*
 * dashboard-probe.c - Zero-fork C23 parallel ICMP + TCP/HTTP probe accelerator
 * Compiled with FTLC (-O3 -march=x86-64 -mno-fma -mno-avx) for OpenWrt x86_64
 * (Intel Atom C2358 Silvermont ISA safe: pure integer/SSE2, zero libm/AVX/FMA/BMI2).
 *
 * Subcommands:
 *   dashboard-probe isp <id> <label> <host> [<id2> <label2> <host2> ...]
 *   dashboard-probe ping <ip> [timeout_ms]
 *   dashboard-probe tcp-batch   (stdin lines: <id> <ip> <port> [http_path])
 */

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>

#define MAX_ISP_TARGETS     32
#define ISP_ROUNDS          2
#define ISP_ROUND_TIMEOUT   1000   /* ms per round */
#define ISP_ROUND_SPACING   25     /* min ms between round 0 and round 1 */

#define MAX_BATCH_TARGETS   64
#define BATCH_BUDGET_MS     1500
#define BATCH_ICMP_WAIT_MS  900
#define HTTP_MAX_BODY       32768
#define HTTP_REQ_MAX        512
#define JSON_MAX_DEPTH      32

typedef struct {
    uint8_t  type;
    uint8_t  code;
    uint16_t checksum;
    uint16_t id;
    uint16_t seq;
} icmp_hdr_t;

static int64_t now_ns(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) {
        return 0;
    }
    return (int64_t)ts.tv_sec * 1000000000LL + (int64_t)ts.tv_nsec;
}

static int64_t ns_to_tenths_ms(int64_t ns) {
    if (ns <= 0) {
        return 1;
    }
    int64_t tenths = (ns + 50000LL) / 100000LL;
    return tenths < 1 ? 1 : tenths;
}

static void print_tenths_ms(int64_t tenths) {
    if (tenths <= 0) {
        fputs("0", stdout);
        return;
    }
    printf("%lld.%lld", (long long)(tenths / 10), (long long)(tenths % 10));
}

static void json_print_string(const char *s) {
    putchar('"');
    if (s) {
        for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
            unsigned char c = *p;
            switch (c) {
                case '"':  fputs("\\\"", stdout); break;
                case '\\': fputs("\\\\", stdout); break;
                case '\b': fputs("\\b", stdout);  break;
                case '\f': fputs("\\f", stdout);  break;
                case '\n': fputs("\\n", stdout);  break;
                case '\r': fputs("\\r", stdout);  break;
                case '\t': fputs("\\t", stdout);  break;
                default:
                    if (c < 0x20) {
                        printf("\\u%04x", (unsigned)c);
                    } else {
                        putchar((int)c);
                    }
                    break;
            }
        }
    }
    putchar('"');
}

static uint16_t icmp_checksum(const void *data, size_t len) {
    const uint8_t *p = (const uint8_t *)data;
    uint32_t sum = 0;
    while (len >= 2) {
        uint16_t word = (uint16_t)(((uint16_t)p[0] << 8) | (uint16_t)p[1]);
        sum += word;
        p += 2;
        len -= 2;
    }
    if (len == 1) {
        sum += (uint32_t)((uint16_t)p[0] << 8);
    }
    while (sum >> 16) {
        sum = (sum & 0xFFFFU) + (sum >> 16);
    }
    return htons((uint16_t)(~sum & 0xFFFFU));
}

static int open_icmp_socket(bool *is_dgram) {
    *is_dgram = false;
    int fd = socket(AF_INET, SOCK_RAW, IPPROTO_ICMP);
    if (fd < 0 && (errno == EPERM || errno == EACCES)) {
        fd = socket(AF_INET, SOCK_DGRAM, IPPROTO_ICMP);
        if (fd >= 0) {
            *is_dgram = true;
        }
    }
    if (fd < 0) {
        return -1;
    }
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0) {
        (void)fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    }
    return fd;
}

static bool send_icmp_echo(int fd, uint32_t dst_addr, uint16_t id, uint16_t seq) {
    uint8_t pkt[32];
    memset(pkt, 0, sizeof(pkt));
    icmp_hdr_t *hdr = (icmp_hdr_t *)pkt;
    hdr->type = 8; /* ICMP Echo Request */
    hdr->code = 0;
    hdr->checksum = 0;
    hdr->id = htons(id);
    hdr->seq = htons(seq);
    /* Fixed recognizable payload */
    static const char payload[24] = "openwrt-dash-ftlc-probe";
    memcpy(pkt + sizeof(icmp_hdr_t), payload, sizeof(payload));
    hdr->checksum = icmp_checksum(pkt, sizeof(pkt));

    struct sockaddr_in dst;
    memset(&dst, 0, sizeof(dst));
    dst.sin_family = AF_INET;
    dst.sin_addr.s_addr = dst_addr;

    ssize_t sent = sendto(fd, pkt, sizeof(pkt), 0, (struct sockaddr *)&dst, sizeof(dst));
    return sent == (ssize_t)sizeof(pkt);
}

static bool recv_icmp_reply(int fd, bool is_dgram, uint16_t expected_id,
                            uint32_t *out_src_addr, uint16_t *out_seq) {
    uint8_t buf[512];
    struct sockaddr_in from;
    socklen_t fromlen = sizeof(from);
    ssize_t n = recvfrom(fd, buf, sizeof(buf), MSG_DONTWAIT,
                         (struct sockaddr *)&from, &fromlen);
    if (n <= 0) {
        return false;
    }

    size_t off = 0;
    if (!is_dgram) {
        if (n < 28) {
            return false;
        }
        uint8_t ver = (uint8_t)(buf[0] >> 4);
        size_t ihl = (size_t)(buf[0] & 0x0FU) * 4U;
        if (ver != 4 || ihl < 20 || (size_t)n < ihl + sizeof(icmp_hdr_t)) {
            return false;
        }
        off = ihl;
    } else {
        if ((size_t)n < sizeof(icmp_hdr_t)) {
            return false;
        }
    }

    const icmp_hdr_t *hdr = (const icmp_hdr_t *)(buf + off);
    if (hdr->type != 0 || hdr->code != 0) { /* ICMP Echo Reply */
        return false;
    }
    if (!is_dgram && ntohs(hdr->id) != expected_id) {
        return false;
    }
    *out_src_addr = from.sin_addr.s_addr;
    *out_seq = ntohs(hdr->seq);
    return true;
}

/* =========================================================================
 * Strict recursive-descent JSON validator (for tcp-batch HTTP body safety)
 * ========================================================================= */
typedef struct {
    const char *p;
    const char *end;
    int depth;
} json_parser_t;

static void jp_skip_ws(json_parser_t *jp) {
    while (jp->p < jp->end) {
        char c = *jp->p;
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') {
            jp->p++;
        } else {
            break;
        }
    }
}

static bool jp_parse_value(json_parser_t *jp);

static bool jp_parse_string(json_parser_t *jp) {
    if (jp->p >= jp->end || *jp->p != '"') {
        return false;
    }
    jp->p++;
    while (jp->p < jp->end) {
        unsigned char c = (unsigned char)*jp->p++;
        if (c == '"') {
            return true;
        }
        if (c < 0x20) {
            return false;
        }
        if (c == '\\') {
            if (jp->p >= jp->end) {
                return false;
            }
            char esc = *jp->p++;
            switch (esc) {
                case '"': case '\\': case '/': case 'b':
                case 'f': case 'n':  case 'r': case 't':
                    break;
                case 'u':
                    for (int i = 0; i < 4; i++) {
                        if (jp->p >= jp->end || !isxdigit((unsigned char)*jp->p)) {
                            return false;
                        }
                        jp->p++;
                    }
                    break;
                default:
                    return false;
            }
        }
    }
    return false;
}

static bool jp_parse_number(json_parser_t *jp) {
    if (jp->p < jp->end && *jp->p == '-') {
        jp->p++;
    }
    if (jp->p >= jp->end) {
        return false;
    }
    if (*jp->p == '0') {
        jp->p++;
    } else if (*jp->p >= '1' && *jp->p <= '9') {
        while (jp->p < jp->end && *jp->p >= '0' && *jp->p <= '9') {
            jp->p++;
        }
    } else {
        return false;
    }
    if (jp->p < jp->end && *jp->p == '.') {
        jp->p++;
        if (jp->p >= jp->end || !isdigit((unsigned char)*jp->p)) {
            return false;
        }
        while (jp->p < jp->end && isdigit((unsigned char)*jp->p)) {
            jp->p++;
        }
    }
    if (jp->p < jp->end && (*jp->p == 'e' || *jp->p == 'E')) {
        jp->p++;
        if (jp->p < jp->end && (*jp->p == '+' || *jp->p == '-')) {
            jp->p++;
        }
        if (jp->p >= jp->end || !isdigit((unsigned char)*jp->p)) {
            return false;
        }
        while (jp->p < jp->end && isdigit((unsigned char)*jp->p)) {
            jp->p++;
        }
    }
    return true;
}

static bool jp_parse_array(json_parser_t *jp) {
    if (jp->depth >= JSON_MAX_DEPTH) {
        return false;
    }
    jp->depth++;
    jp->p++; /* '[' */
    jp_skip_ws(jp);
    if (jp->p < jp->end && *jp->p == ']') {
        jp->p++;
        jp->depth--;
        return true;
    }
    for (;;) {
        if (!jp_parse_value(jp)) {
            return false;
        }
        jp_skip_ws(jp);
        if (jp->p >= jp->end) {
            return false;
        }
        if (*jp->p == ']') {
            jp->p++;
            jp->depth--;
            return true;
        }
        if (*jp->p != ',') {
            return false;
        }
        jp->p++;
        jp_skip_ws(jp);
    }
}

static bool jp_parse_object(json_parser_t *jp) {
    if (jp->depth >= JSON_MAX_DEPTH) {
        return false;
    }
    jp->depth++;
    jp->p++; /* '{' */
    jp_skip_ws(jp);
    if (jp->p < jp->end && *jp->p == '}') {
        jp->p++;
        jp->depth--;
        return true;
    }
    for (;;) {
        if (!jp_parse_string(jp)) {
            return false;
        }
        jp_skip_ws(jp);
        if (jp->p >= jp->end || *jp->p != ':') {
            return false;
        }
        jp->p++;
        jp_skip_ws(jp);
        if (!jp_parse_value(jp)) {
            return false;
        }
        jp_skip_ws(jp);
        if (jp->p >= jp->end) {
            return false;
        }
        if (*jp->p == '}') {
            jp->p++;
            jp->depth--;
            return true;
        }
        if (*jp->p != ',') {
            return false;
        }
        jp->p++;
        jp_skip_ws(jp);
    }
}

static bool jp_parse_literal(json_parser_t *jp, const char *lit, size_t n) {
    if ((size_t)(jp->end - jp->p) < n) {
        return false;
    }
    if (memcmp(jp->p, lit, n) != 0) {
        return false;
    }
    jp->p += n;
    return true;
}

static bool jp_parse_value(json_parser_t *jp) {
    jp_skip_ws(jp);
    if (jp->p >= jp->end) {
        return false;
    }
    switch (*jp->p) {
        case '{': return jp_parse_object(jp);
        case '[': return jp_parse_array(jp);
        case '"': return jp_parse_string(jp);
        case 't': return jp_parse_literal(jp, "true", 4);
        case 'f': return jp_parse_literal(jp, "false", 5);
        case 'n': return jp_parse_literal(jp, "null", 4);
        default:  return jp_parse_number(jp);
    }
}

static bool is_valid_json_container(const char *buf, size_t len) {
    if (!buf || len < 2) {
        return false;
    }
    json_parser_t jp = { .p = buf, .end = buf + len, .depth = 0 };
    jp_skip_ws(&jp);
    if (jp.p >= jp.end || (*jp.p != '{' && *jp.p != '[')) {
        return false;
    }
    if (!jp_parse_value(&jp)) {
        return false;
    }
    jp_skip_ws(&jp);
    return jp.p == jp.end;
}

/* =========================================================================
 * Subcommand 1: dashboard-probe isp <id> <label> <host> ...
 * ========================================================================= */
typedef struct {
    const char *id;
    const char *label;
    const char *host;
    uint32_t    addr;
    bool        valid;
    bool        sent[ISP_ROUNDS];
    bool        got[ISP_ROUNDS];
    int64_t     sent_ns[ISP_ROUNDS];
    int64_t     rtt_ns[ISP_ROUNDS];
} isp_target_t;

static int cmd_isp(int argc, char **argv) {
    int rem = argc - 2;
    if (rem < 3 || (rem % 3) != 0) {
        fputs("[]\n", stdout);
        return 1;
    }
    int count = rem / 3;
    if (count > MAX_ISP_TARGETS) {
        count = MAX_ISP_TARGETS;
    }

    isp_target_t targets[MAX_ISP_TARGETS];
    memset(targets, 0, sizeof(targets));
    int valid_count = 0;

    for (int i = 0; i < count; i++) {
        targets[i].id = argv[2 + i * 3];
        targets[i].label = argv[2 + i * 3 + 1];
        targets[i].host = argv[2 + i * 3 + 2];
        struct in_addr in;
        if (inet_pton(AF_INET, targets[i].host, &in) == 1) {
            targets[i].addr = in.s_addr;
            targets[i].valid = true;
            valid_count++;
        }
    }

    bool is_dgram = false;
    int fd = open_icmp_socket(&is_dgram);
    uint16_t icmp_id = (uint16_t)((getpid() & 0xFFFF) ^ 0x5A3C);

    if (fd >= 0 && valid_count > 0) {
        for (int r = 0; r < ISP_ROUNDS; r++) {
            int64_t round_start = now_ns();
            int pending = 0;

            for (int i = 0; i < count; i++) {
                if (!targets[i].valid) {
                    continue;
                }
                uint16_t seq = (uint16_t)(((unsigned)i << 4) | (unsigned)r);
                targets[i].sent_ns[r] = now_ns();
                if (send_icmp_echo(fd, targets[i].addr, icmp_id, seq)) {
                    targets[i].sent[r] = true;
                    pending++;
                }
            }

            int64_t deadline = round_start + (int64_t)ISP_ROUND_TIMEOUT * 1000000LL;
            while (pending > 0) {
                int64_t now = now_ns();
                if (now >= deadline) {
                    break;
                }
                int wait_ms = (int)((deadline - now + 999999LL) / 1000000LL);
                if (wait_ms < 1) {
                    wait_ms = 1;
                }

                struct pollfd pfd = { .fd = fd, .events = POLLIN, .revents = 0 };
                int pr = poll(&pfd, 1, wait_ms);
                if (pr < 0) {
                    if (errno == EINTR) {
                        continue;
                    }
                    break;
                }
                if (pr == 0) {
                    break;
                }
                if (pfd.revents & POLLIN) {
                    uint32_t src_addr = 0;
                    uint16_t seq = 0;
                    while (recv_icmp_reply(fd, is_dgram, icmp_id, &src_addr, &seq)) {
                        int64_t recv_t = now_ns();
                        int tidx = (int)(seq >> 4);
                        int ridx = (int)(seq & 0x0F);
                        if (tidx >= 0 && tidx < count && ridx >= 0 && ridx < ISP_ROUNDS) {
                            isp_target_t *t = &targets[tidx];
                            if (t->valid && t->addr == src_addr && t->sent[ridx] && !t->got[ridx]) {
                                t->got[ridx] = true;
                                int64_t dt = recv_t - t->sent_ns[ridx];
                                t->rtt_ns[ridx] = dt > 0 ? dt : 1;
                                if (ridx == r && pending > 0) {
                                    pending--;
                                }
                            }
                        }
                    }
                }
            }

            /* Brief spacing before next round to avoid gateway ICMP rate-limit */
            if (r + 1 < ISP_ROUNDS) {
                int64_t elapsed_ms = (now_ns() - round_start) / 1000000LL;
                if (elapsed_ms < ISP_ROUND_SPACING) {
                    struct timespec sp;
                    int64_t diff_ms = ISP_ROUND_SPACING - elapsed_ms;
                    sp.tv_sec = diff_ms / 1000;
                    sp.tv_nsec = (diff_ms % 1000) * 1000000LL;
                    nanosleep(&sp, NULL);
                }
            }
        }
        close(fd);
    }

    putchar('[');
    for (int i = 0; i < count; i++) {
        isp_target_t *t = &targets[i];
        int recv_cnt = 0;
        int64_t min_ns = 0, max_ns = 0, sum_ns = 0;
        for (int r = 0; r < ISP_ROUNDS; r++) {
            if (t->got[r]) {
                int64_t v = t->rtt_ns[r];
                if (recv_cnt == 0 || v < min_ns) min_ns = v;
                if (recv_cnt == 0 || v > max_ns) max_ns = v;
                sum_ns += v;
                recv_cnt++;
            }
        }

        int loss = ((ISP_ROUNDS - recv_cnt) * 100) / ISP_ROUNDS;
        int64_t min_t = 0, max_t = 0, avg_t = 0, jit_t = 0;
        const char *status = "down";

        if (recv_cnt > 0) {
            min_t = ns_to_tenths_ms(min_ns);
            max_t = ns_to_tenths_ms(max_ns);
            avg_t = ns_to_tenths_ms(sum_ns / recv_cnt);
            jit_t = max_t >= min_t ? (max_t - min_t) : 0;
            status = (loss == 0 && avg_t < 850) ? "healthy" : "degraded";
        }

        if (i > 0) putchar(',');
        fputs("{\"id\":", stdout);
        json_print_string(t->id);
        fputs(",\"label\":", stdout);
        json_print_string(t->label);
        fputs(",\"host\":", stdout);
        json_print_string(t->host);
        fputs(",\"avgMs\":", stdout);
        print_tenths_ms(avg_t);
        fputs(",\"minMs\":", stdout);
        print_tenths_ms(min_t);
        fputs(",\"maxMs\":", stdout);
        print_tenths_ms(max_t);
        fputs(",\"jitterMs\":", stdout);
        if (recv_cnt > 0 && jit_t == 0) {
            fputs("0.0", stdout);
        } else {
            print_tenths_ms(jit_t);
        }
        printf(",\"lossPercent\":%d,\"status\":\"%s\"}", loss, status);
    }
    fputs("]\n", stdout);
    return 0;
}

/* =========================================================================
 * Subcommand 2: dashboard-probe ping <ip> [timeout_ms]
 * ========================================================================= */
static int cmd_ping(int argc, char **argv) {
    if (argc < 3) {
        fputs("{\"reachable\":false,\"latencyMs\":0}\n", stdout);
        return 1;
    }

    const char *ip = argv[2];
    int timeout_ms = 1000;
    if (argc >= 4) {
        long v = strtol(argv[3], NULL, 10);
        if (v >= 50 && v <= 10000) {
            timeout_ms = (int)v;
        }
    }

    struct in_addr in;
    if (inet_pton(AF_INET, ip, &in) != 1) {
        fputs("{\"reachable\":false,\"latencyMs\":0}\n", stdout);
        return 0;
    }

    bool is_dgram = false;
    int fd = open_icmp_socket(&is_dgram);
    if (fd < 0) {
        fputs("{\"reachable\":false,\"latencyMs\":0}\n", stdout);
        return 0;
    }

    uint16_t icmp_id = (uint16_t)((getpid() & 0xFFFF) ^ 0x2F91);
    uint16_t seq = 1;
    int64_t sent_t = now_ns();
    bool reachable = false;
    int64_t rtt_tenths = 0;

    if (send_icmp_echo(fd, in.s_addr, icmp_id, seq)) {
        int64_t deadline = sent_t + (int64_t)timeout_ms * 1000000LL;
        while (!reachable) {
            int64_t now = now_ns();
            if (now >= deadline) {
                break;
            }
            int wait_ms = (int)((deadline - now + 999999LL) / 1000000LL);
            if (wait_ms < 1) wait_ms = 1;

            struct pollfd pfd = { .fd = fd, .events = POLLIN, .revents = 0 };
            int pr = poll(&pfd, 1, wait_ms);
            if (pr < 0) {
                if (errno == EINTR) continue;
                break;
            }
            if (pr == 0) {
                break;
            }
            if (pfd.revents & POLLIN) {
                uint32_t src_addr = 0;
                uint16_t rseq = 0;
                while (recv_icmp_reply(fd, is_dgram, icmp_id, &src_addr, &rseq)) {
                    if (src_addr == in.s_addr && rseq == seq) {
                        int64_t dt = now_ns() - sent_t;
                        rtt_tenths = ns_to_tenths_ms(dt);
                        reachable = true;
                        break;
                    }
                }
            }
        }
    }

    close(fd);
    if (reachable) {
        fputs("{\"reachable\":true,\"latencyMs\":", stdout);
        print_tenths_ms(rtt_tenths);
        fputs("}\n", stdout);
    } else {
        fputs("{\"reachable\":false,\"latencyMs\":0}\n", stdout);
    }
    return 0;
}

/* =========================================================================
 * Subcommand 3: dashboard-probe tcp-batch
 * stdin lines: <id> <ip> <port> [http_path]
 * ========================================================================= */
typedef enum {
    TCP_NONE = 0,
    TCP_CONNECTING,
    TCP_HTTP_WRITE,
    TCP_HTTP_READ,
    TCP_DONE
} tcp_state_t;

typedef struct {
    int64_t     icmp_sent_ns;
    int64_t     icmp_tenths;
    int64_t     tcp_start_ns;
    int64_t     tcp_tenths;
    size_t      req_len;
    size_t      req_off;
    char       *resp_buf;
    size_t      resp_len;
    uint32_t    addr;
    int         fd;
    tcp_state_t state;
    int         http_status;
    uint16_t    port;
    bool        valid;
    bool        has_http;
    bool        icmp_sent;
    bool        icmp_ok;
    bool        tcp_open;
    char        id[64];
    char        ip[48];
    char        http_path[256];
    char        req_buf[HTTP_REQ_MAX];
} batch_target_t;

static void close_target_tcp(batch_target_t *t) {
    if (t->fd >= 0) {
        close(t->fd);
        t->fd = -1;
    }
    t->state = TCP_DONE;
}

static void start_http_write(batch_target_t *t) {
    int n = snprintf(t->req_buf, sizeof(t->req_buf),
                     "GET %s HTTP/1.0\r\nHost: %s\r\nUser-Agent: openwrt-dashboard-probe/1.0\r\nConnection: close\r\n\r\n",
                     t->http_path, t->ip);
    if (n <= 0 || (size_t)n >= sizeof(t->req_buf)) {
        close_target_tcp(t);
        return;
    }
    t->req_len = (size_t)n;
    t->req_off = 0;
    t->resp_buf = (char *)malloc(HTTP_MAX_BODY + 1);
    t->resp_len = 0;
    if (!t->resp_buf) {
        close_target_tcp(t);
        return;
    }
    t->state = TCP_HTTP_WRITE;
}

static void parse_http_response(const batch_target_t *t, int *out_status,
                                const char **out_body, size_t *out_body_len) {
    *out_status = 0;
    *out_body = NULL;
    *out_body_len = 0;
    if (!t->resp_buf || t->resp_len < 12) {
        return;
    }
    /* Match "HTTP/1.x NNN" */
    if (memcmp(t->resp_buf, "HTTP/", 5) != 0) {
        return;
    }
    const char *sp = memchr(t->resp_buf, ' ', t->resp_len > 16 ? 16 : t->resp_len);
    if (!sp || (size_t)(sp - t->resp_buf) + 4 > t->resp_len) {
        return;
    }
    while (sp < t->resp_buf + t->resp_len && *sp == ' ') sp++;
    if ((size_t)(t->resp_buf + t->resp_len - sp) < 3 ||
        !isdigit((unsigned char)sp[0]) ||
        !isdigit((unsigned char)sp[1]) ||
        !isdigit((unsigned char)sp[2])) {
        return;
    }
    int status = (sp[0] - '0') * 100 + (sp[1] - '0') * 10 + (sp[2] - '0');
    *out_status = status;

    /* Find header/body separator */
    const char *sep = NULL;
    size_t sep_len = 0;
    for (size_t i = 0; i + 3 < t->resp_len; i++) {
        if (t->resp_buf[i] == '\r' && t->resp_buf[i + 1] == '\n' &&
            t->resp_buf[i + 2] == '\r' && t->resp_buf[i + 3] == '\n') {
            sep = t->resp_buf + i;
            sep_len = 4;
            break;
        }
    }
    if (!sep) {
        for (size_t i = 0; i + 1 < t->resp_len; i++) {
            if (t->resp_buf[i] == '\n' && t->resp_buf[i + 1] == '\n') {
                sep = t->resp_buf + i;
                sep_len = 2;
                break;
            }
        }
    }
    if (!sep) {
        return;
    }

    const char *body = sep + sep_len;
    size_t blen = (size_t)((t->resp_buf + t->resp_len) - body);
    while (blen > 0 && (*body == ' ' || *body == '\t' || *body == '\r' || *body == '\n')) {
        body++;
        blen--;
    }
    while (blen > 0 && (body[blen - 1] == ' ' || body[blen - 1] == '\t' ||
                        body[blen - 1] == '\r' || body[blen - 1] == '\n')) {
        blen--;
    }
    *out_body = body;
    *out_body_len = blen;
}

static int cmd_tcp_batch(void) {
    signal(SIGPIPE, SIG_IGN);

    batch_target_t targets[MAX_BATCH_TARGETS];
    memset(targets, 0, sizeof(targets));
    for (int i = 0; i < MAX_BATCH_TARGETS; i++) {
        targets[i].fd = -1;
        targets[i].state = TCP_NONE;
    }

    char line[512];
    int count = 0;
    while (count < MAX_BATCH_TARGETS && fgets(line, sizeof(line), stdin) != NULL) {
        char *p = line;
        while (*p && isspace((unsigned char)*p)) p++;
        if (*p == '\0' || *p == '#') {
            continue;
        }

        char id[64] = {0};
        char ip[48] = {0};
        long port_l = 0;
        char path[256] = {0};
        int fields = sscanf(p, "%63s %47s %ld %255s", id, ip, &port_l, path);
        if (fields < 3) {
            continue;
        }

        batch_target_t *t = &targets[count];
        snprintf(t->id, sizeof(t->id), "%s", id);
        snprintf(t->ip, sizeof(t->ip), "%s", ip);
        if (port_l > 0 && port_l <= 65535) {
            t->port = (uint16_t)port_l;
        }
        if (fields >= 4 && path[0] == '/') {
            snprintf(t->http_path, sizeof(t->http_path), "%s", path);
            t->has_http = true;
        }

        struct in_addr in;
        if (inet_pton(AF_INET, t->ip, &in) == 1) {
            t->addr = in.s_addr;
            t->valid = true;
        }
        count++;
    }

    if (count == 0) {
        fputs("{}\n", stdout);
        return 0;
    }

    int64_t start_ns = now_ns();
    int64_t deadline_ns = start_ns + (int64_t)BATCH_BUDGET_MS * 1000000LL;
    int64_t icmp_deadline_ns = start_ns + (int64_t)BATCH_ICMP_WAIT_MS * 1000000LL;

    bool is_dgram = false;
    int icmp_fd = open_icmp_socket(&is_dgram);
    uint16_t icmp_id = (uint16_t)((getpid() & 0xFFFF) ^ 0x7B15);

    /* Launch all ICMP + non-blocking TCP connects concurrently */
    for (int i = 0; i < count; i++) {
        batch_target_t *t = &targets[i];
        if (!t->valid) {
            t->state = TCP_DONE;
            continue;
        }

        if (icmp_fd >= 0) {
            t->icmp_sent_ns = now_ns();
            if (send_icmp_echo(icmp_fd, t->addr, icmp_id, (uint16_t)i)) {
                t->icmp_sent = true;
            }
        }

        if (t->port == 0) {
            t->state = TCP_DONE;
            continue;
        }

        int sfd = socket(AF_INET, SOCK_STREAM, 0);
        if (sfd < 0) {
            t->state = TCP_DONE;
            continue;
        }
        int fl = fcntl(sfd, F_GETFL, 0);
        if (fl >= 0) {
            (void)fcntl(sfd, F_SETFL, fl | O_NONBLOCK);
        }

        struct sockaddr_in dst;
        memset(&dst, 0, sizeof(dst));
        dst.sin_family = AF_INET;
        dst.sin_port = htons(t->port);
        dst.sin_addr.s_addr = t->addr;

        t->tcp_start_ns = now_ns();
        int rc = connect(sfd, (struct sockaddr *)&dst, sizeof(dst));
        if (rc == 0) {
            t->fd = sfd;
            t->tcp_open = true;
            t->tcp_tenths = ns_to_tenths_ms(now_ns() - t->tcp_start_ns);
            if (t->has_http) {
                start_http_write(t);
            } else {
                close_target_tcp(t);
            }
        } else if (errno == EINPROGRESS) {
            t->fd = sfd;
            t->state = TCP_CONNECTING;
        } else {
            close(sfd);
            t->state = TCP_DONE;
        }
    }

    /* Main non-blocking poll() event loop */
    struct pollfd pfds[MAX_BATCH_TARGETS + 1];
    int pfd_target_idx[MAX_BATCH_TARGETS + 1];

    for (;;) {
        int64_t now = now_ns();
        if (now >= deadline_ns) {
            break;
        }

        int nfds = 0;
        bool need_icmp = false;
        bool need_tcp = false;

        for (int i = 0; i < count; i++) {
            batch_target_t *t = &targets[i];
            if (!t->valid) continue;

            if (t->state != TCP_DONE && t->fd >= 0) {
                need_tcp = true;
                short ev = 0;
                if (t->state == TCP_CONNECTING || t->state == TCP_HTTP_WRITE) {
                    ev = POLLOUT;
                } else if (t->state == TCP_HTTP_READ) {
                    ev = POLLIN;
                }
                pfds[nfds].fd = t->fd;
                pfds[nfds].events = ev;
                pfds[nfds].revents = 0;
                pfd_target_idx[nfds] = i;
                nfds++;
            }

            /* Wait for ICMP if:
             * - ping-only target (port == 0) and no reply yet, OR
             * - TCP failed (!tcp_open) and still within ICMP wait window, OR
             * - TCP still active (collect ICMP opportunistically alongside TCP) */
            if (icmp_fd >= 0 && t->icmp_sent && !t->icmp_ok) {
                if (t->port == 0 || t->state != TCP_DONE || (!t->tcp_open && now < icmp_deadline_ns)) {
                    need_icmp = true;
                }
            }
        }

        if (!need_tcp && !need_icmp) {
            break;
        }

        int icmp_pfd_idx = -1;
        if (need_icmp && icmp_fd >= 0) {
            icmp_pfd_idx = nfds;
            pfds[nfds].fd = icmp_fd;
            pfds[nfds].events = POLLIN;
            pfds[nfds].revents = 0;
            pfd_target_idx[nfds] = -1;
            nfds++;
        }

        int64_t next_stop = deadline_ns;
        if (!need_tcp && need_icmp) {
            /* Check if any ping-only target exists; if none, cap at icmp_deadline_ns */
            bool has_ping_only = false;
            for (int i = 0; i < count; i++) {
                if (targets[i].valid && targets[i].port == 0 && targets[i].icmp_sent && !targets[i].icmp_ok) {
                    has_ping_only = true;
                    break;
                }
            }
            if (!has_ping_only && icmp_deadline_ns < next_stop) {
                next_stop = icmp_deadline_ns;
            }
        }

        int wait_ms = (int)((next_stop - now + 999999LL) / 1000000LL);
        if (wait_ms < 1) wait_ms = 1;

        int pr = poll(pfds, (nfds_t)nfds, wait_ms);
        if (pr < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (pr == 0) {
            continue;
        }

        /* Drain ICMP replies */
        if (icmp_pfd_idx >= 0 && (pfds[icmp_pfd_idx].revents & POLLIN)) {
            uint32_t src_addr = 0;
            uint16_t seq = 0;
            while (recv_icmp_reply(icmp_fd, is_dgram, icmp_id, &src_addr, &seq)) {
                int64_t recv_t = now_ns();
                int idx = (int)seq;
                if (idx >= 0 && idx < count) {
                    batch_target_t *t = &targets[idx];
                    if (t->valid && t->addr == src_addr && t->icmp_sent && !t->icmp_ok) {
                        t->icmp_ok = true;
                        t->icmp_tenths = ns_to_tenths_ms(recv_t - t->icmp_sent_ns);
                    }
                }
            }
        }

        /* Advance TCP / HTTP state machines */
        for (int k = 0; k < nfds; k++) {
            int idx = pfd_target_idx[k];
            if (idx < 0 || pfds[k].revents == 0) {
                continue;
            }
            batch_target_t *t = &targets[idx];
            short rev = pfds[k].revents;

            if (t->state == TCP_CONNECTING) {
                int err = 0;
                socklen_t errlen = sizeof(err);
                if (getsockopt(t->fd, SOL_SOCKET, SO_ERROR, &err, &errlen) < 0 || err != 0) {
                    close_target_tcp(t);
                } else {
                    t->tcp_open = true;
                    t->tcp_tenths = ns_to_tenths_ms(now_ns() - t->tcp_start_ns);
                    if (t->has_http) {
                        start_http_write(t);
                    } else {
                        close_target_tcp(t);
                    }
                }
            } else if (t->state == TCP_HTTP_WRITE) {
                if (rev & (POLLERR | POLLHUP | POLLNVAL)) {
                    close_target_tcp(t);
                    continue;
                }
                while (t->req_off < t->req_len) {
                    ssize_t w = send(t->fd, t->req_buf + t->req_off,
                                     t->req_len - t->req_off, MSG_NOSIGNAL);
                    if (w > 0) {
                        t->req_off += (size_t)w;
                    } else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
                        break;
                    } else {
                        close_target_tcp(t);
                        break;
                    }
                }
                if (t->state == TCP_HTTP_WRITE && t->req_off >= t->req_len) {
                    t->state = TCP_HTTP_READ;
                }
            } else if (t->state == TCP_HTTP_READ) {
                for (;;) {
                    if (t->resp_len >= HTTP_MAX_BODY) {
                        close_target_tcp(t);
                        break;
                    }
                    ssize_t r = recv(t->fd, t->resp_buf + t->resp_len,
                                     HTTP_MAX_BODY - t->resp_len, 0);
                    if (r > 0) {
                        t->resp_len += (size_t)r;
                    } else if (r == 0) {
                        close_target_tcp(t);
                        break;
                    } else if (errno == EAGAIN || errno == EWOULDBLOCK) {
                        break;
                    } else {
                        close_target_tcp(t);
                        break;
                    }
                }
            }
        }
    }

    if (icmp_fd >= 0) {
        close(icmp_fd);
    }

    putchar('{');
    for (int i = 0; i < count; i++) {
        batch_target_t *t = &targets[i];
        close_target_tcp(t);

        int http_status = 0;
        const char *body = NULL;
        size_t body_len = 0;
        bool body_is_json = false;
        if (t->has_http && t->resp_buf && t->resp_len > 0) {
            parse_http_response(t, &http_status, &body, &body_len);
            if (http_status >= 200 && http_status < 300 && body && body_len > 0) {
                body_is_json = is_valid_json_container(body, body_len);
            }
        }

        bool reachable = t->icmp_ok || t->tcp_open;
        int64_t lat_tenths = 0;
        if (t->tcp_open) {
            lat_tenths = t->tcp_tenths;
        } else if (t->icmp_ok) {
            lat_tenths = t->icmp_tenths;
        }

        if (i > 0) putchar(',');
        json_print_string(t->id);
        printf(":{\"open\":%s,\"reachable\":%s,\"latencyMs\":",
               t->tcp_open ? "true" : "false",
               reachable ? "true" : "false");
        print_tenths_ms(lat_tenths);
        fputs(",\"icmpMs\":", stdout);
        print_tenths_ms(t->icmp_ok ? t->icmp_tenths : 0);
        printf(",\"httpStatus\":%d", http_status);
        if (body_is_json) {
            fputs(",\"body\":", stdout);
            fwrite(body, 1, body_len, stdout);
        }
        putchar('}');

        free(t->resp_buf);
        t->resp_buf = NULL;
    }
    fputs("}\n", stdout);
    return 0;
}

static void print_usage(void) {
    fputs(
        "Usage:\n"
        "  dashboard-probe isp <id> <label> <host> [<id2> <label2> <host2> ...]\n"
        "  dashboard-probe ping <ip> [timeout_ms]\n"
        "  dashboard-probe tcp-batch   (stdin lines: <id> <ip> <port> [http_path])\n",
        stderr
    );
}

int main(int argc, char **argv) {
    if (argc < 2) {
        print_usage();
        return 1;
    }
    if (strcmp(argv[1], "isp") == 0) {
        return cmd_isp(argc, argv);
    }
    if (strcmp(argv[1], "ping") == 0) {
        return cmd_ping(argc, argv);
    }
    if (strcmp(argv[1], "tcp-batch") == 0) {
        return cmd_tcp_batch();
    }
    print_usage();
    return 1;
}
