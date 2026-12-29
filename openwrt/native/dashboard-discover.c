/*
 * dashboard-discover.c - Zero-fork FTLC C23 multi-protocol LAN device discovery daemon
 * Compiled with FTLC (-O3 -march=x86-64 -mno-fma -mno-avx -Wall) for x86_64
 * (Intel Atom C2358 Silvermont ISA safe: pure integer, zero libm/AVX/FMA/BMI2).
 *
 * Protocols:
 *   1. LLDP (AF_PACKET EtherType 0x88cc) - passive L2 listener
 *   2. CDP  (AF_PACKET ETH_P_802_2, dst 01:00:0c:cc:cc:cc, SNAP 0x2000) - passive L2 listener
 *   3. MNDP (UDP :5678) - passive + active broadcast probe
 *   4. mDNS (UDP 224.0.0.251:5353) - passive listener + active reverse PTR queries
 *   5. NetBIOS NBSTAT (UDP :137) - active sweep for workstation names
 *   6. Lightweight HTTP <title> probe (:80, :18789, 500ms budget) for unnamed LAN hosts
 *   7. Compact IEEE OUI vendor table (strictly generic hardware vendors)
 *
 * Output: atomic JSON at /tmp/dashboard-neighbors.json
 * Usage:  dashboard-discover [--once] [--sweep-sec N] [--out PATH]
 */

#define _GNU_SOURCE
#include <arpa/inet.h>
#include <ctype.h>
#include <dirent.h>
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
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <time.h>
#include <unistd.h>

#ifndef AF_PACKET
#define AF_PACKET 17
#endif
#ifndef SOL_PACKET
#define SOL_PACKET 263
#endif
#ifndef PACKET_ADD_MEMBERSHIP
#define PACKET_ADD_MEMBERSHIP 1
#endif
#ifndef PACKET_MR_MULTICAST
#define PACKET_MR_MULTICAST 0
#endif
#ifndef ETH_P_802_2
#define ETH_P_802_2 0x0004
#endif
#ifndef ETH_P_LLDP
#define ETH_P_LLDP 0x88CC
#endif
#ifndef DISC_SIOCGIFINDEX
#define DISC_SIOCGIFINDEX 0x8933UL
#endif
#ifndef DISC_SIOCGIFADDR
#define DISC_SIOCGIFADDR 0x8915UL
#endif
#ifndef DISC_SIOCGIFFLAGS
#define DISC_SIOCGIFFLAGS 0x8913UL
#endif
#ifndef DISC_IFF_UP
#define DISC_IFF_UP 0x1
#endif

#define DEFAULT_OUT_PATH     "/tmp/dashboard-neighbors.json"
#define DEFAULT_SWEEP_SEC    60
#define ENTRY_EXPIRE_SEC     900
#define MAX_NEIGHBORS        128
#define MAX_LAN_HOSTS        96
#define MAX_SLAVES           32
#define MAX_LOCAL_MACS       32
#define HTTP_PROBE_BUDGET_MS 600
#define HTTP_READ_MAX        16384

/* Linux ABI structs for AF_PACKET & ioctl without glibc/musl header drift */
typedef struct {
    uint16_t sll_family;
    uint16_t sll_protocol;
    int32_t  sll_ifindex;
    uint16_t sll_hatype;
    uint8_t  sll_pkttype;
    uint8_t  sll_halen;
    uint8_t  sll_addr[8];
} disc_sockaddr_ll_t;

typedef struct {
    int32_t  mr_ifindex;
    uint16_t mr_type;
    uint16_t mr_alen;
    uint8_t  mr_address[8];
} disc_packet_mreq_t;

typedef struct {
    char ifr_name[16];
    union {
        struct sockaddr ifr_addr;
        int32_t         ifr_ifindex;
        int16_t         ifr_flags;
        char            pad[24];
    } u;
} disc_ifreq_t;

typedef struct {
    uint8_t  mac_addr[6];
    uint8_t  port_no;
    uint8_t  is_local;
    uint32_t ageing_timer_value;
    uint8_t  port_hi;
    uint8_t  pad0;
    uint16_t unused;
} disc_fdb_entry_t;

/* Protocol priority: higher wins for name/proto */
enum {
    PROTO_NONE = 0,
    PROTO_OUI  = 1,
    PROTO_HTTP = 2,
    PROTO_NBNS = 3,
    PROTO_MDNS = 4,
    PROTO_MNDP = 5,
    PROTO_CDP  = 6,
    PROTO_LLDP = 7,
};

typedef struct {
    int64_t last_seen;
    int     proto_rank;
    bool    used;
    char    mac[18];
    char    ip[24];
    char    name[96];
    char    proto[12];
    char    model[96];
    char    system_desc[192];
    char    remote_port[64];
    char    local_if[24];
    char    vendor[48];
    char    _pad[1];
} Neighbor;

typedef struct {
    uint32_t ip_be;
    bool     has_dhcp_name;
    char     ip[24];
    char     mac[18];
    char     dev[24];
    char     local_if[24];
    char     _pad[1];
} LanHost;

typedef struct {
    int32_t  ifindex;
    uint16_t port_no;
    bool     is_wireless;
    char     name[24];
    char     _pad[1];
} BridgeSlave;

static volatile sig_atomic_t g_stop = 0;

static void handle_sig(int sig) {
    (void)sig;
    g_stop = 1;
}

/* ---------------- Compact IEEE OUI Vendor Table ---------------- */

typedef struct {
    const char *prefix; /* "AA:BB:CC" uppercase */
    const char *vendor;
} OuiEntry;

static const OuiEntry OUI_TABLE[] = {
    /* Apple */
    { "00:03:93", "Apple" }, { "00:1C:B3", "Apple" }, { "00:25:00", "Apple" },
    { "28:CF:DA", "Apple" }, { "3C:15:C2", "Apple" }, { "40:6C:8F", "Apple" },
    { "60:03:08", "Apple" }, { "70:56:81", "Apple" }, { "88:66:A5", "Apple" },
    { "A4:83:E7", "Apple" }, { "AC:BC:32", "Apple" }, { "BC:92:6B", "Apple" },
    { "D0:03:4B", "Apple" }, { "F0:18:98", "Apple" }, { "F4:5C:89", "Apple" },
    /* Dell */
    { "00:14:22", "Dell" },  { "14:FE:B5", "Dell" },  { "18:03:73", "Dell" },
    { "24:6E:96", "Dell" },  { "34:17:EB", "Dell" },  { "54:05:DB", "Dell" },
    { "54:9F:35", "Dell" },  { "B0:7B:25", "Dell" },  { "B8:2A:72", "Dell" },
    { "D4:BE:D9", "Dell" },  { "E8:65:5F", "Dell" },  { "F8:BC:12", "Dell" },
    /* Intel */
    { "00:1B:21", "Intel" }, { "00:21:6A", "Intel" }, { "00:24:D7", "Intel" },
    { "3C:A9:F4", "Intel" }, { "48:51:B7", "Intel" }, { "68:05:CA", "Intel" },
    { "7C:B2:7D", "Intel" }, { "80:86:F2", "Intel" }, { "94:65:9C", "Intel" },
    { "A0:A4:C5", "Intel" }, { "A4:C4:94", "Intel" }, { "B4:2E:99", "Intel" },
    { "D4:3D:7E", "Intel" }, { "E8:6A:64", "Intel" }, { "F4:8C:50", "Intel" },
    /* Lenovo / HP / ASUS */
    { "28:D2:44", "Lenovo" },{ "60:D9:C7", "Lenovo" },{ "90:2E:16", "Lenovo" },
    { "C8:5B:76", "Lenovo" },{ "00:1E:0B", "HP" },    { "3C:D9:2B", "HP" },
    { "94:57:A5", "HP" },    { "D4:85:64", "HP" },    { "04:D4:C4", "ASUS" },
    { "10:7B:44", "ASUS" },  { "2C:FD:A1", "ASUS" },  { "38:D5:47", "ASUS" },
    { "AC:9E:17", "ASUS" },
    /* MikroTik / Ubiquiti / Cisco / TP-Link / Netgear / D-Link */
    { "00:0C:42", "MikroTik" }, { "2C:C8:1B", "MikroTik" }, { "48:8F:5A", "MikroTik" },
    { "4C:5E:0C", "MikroTik" }, { "64:D1:54", "MikroTik" }, { "6C:3B:6B", "MikroTik" },
    { "74:4D:28", "MikroTik" }, { "B8:69:F4", "MikroTik" }, { "CC:2D:E0", "MikroTik" },
    { "D4:01:C3", "MikroTik" }, { "DC:2C:6E", "MikroTik" }, { "E4:8D:8C", "MikroTik" },
    { "00:27:22", "Ubiquiti" }, { "04:18:D6", "Ubiquiti" }, { "18:E8:29", "Ubiquiti" },
    { "24:A4:3C", "Ubiquiti" }, { "44:D9:E7", "Ubiquiti" }, { "68:72:51", "Ubiquiti" },
    { "74:83:C2", "Ubiquiti" }, { "78:8A:20", "Ubiquiti" }, { "80:2A:A8", "Ubiquiti" },
    { "B4:FB:E4", "Ubiquiti" }, { "DC:9F:DB", "Ubiquiti" }, { "E0:63:DA", "Ubiquiti" },
    { "F0:9F:C2", "Ubiquiti" }, { "FC:EC:DA", "Ubiquiti" },
    { "00:0C:29", "VMware" },   { "00:50:56", "VMware" },   { "52:54:00", "QEMU" },
    { "00:1A:A1", "Cisco" },    { "00:1E:13", "Cisco" },    { "00:24:14", "Cisco" },
    { "58:AC:78", "Cisco" },    { "68:BD:AB", "Cisco" },    { "B0:AA:77", "Cisco" },
    { "14:CC:20", "TP-Link" },  { "30:B5:C2", "TP-Link" },  { "50:C7:BF", "TP-Link" },
    { "60:E3:27", "TP-Link" },  { "74:DA:88", "TP-Link" },  { "98:DA:C4", "TP-Link" },
    { "B0:BE:76", "TP-Link" },  { "C0:06:C3", "TP-Link" },  { "E8:48:B8", "TP-Link" },
    { "00:14:6C", "Netgear" },  { "28:C6:8E", "Netgear" },  { "A0:40:A0", "Netgear" },
    { "00:1B:11", "D-Link" },   { "1C:7E:E5", "D-Link" },   { "C8:BE:19", "D-Link" },
    /* Samsung / Xiaomi / Huawei / Google / Amazon */
    { "00:26:37", "Samsung" },  { "18:3A:2D", "Samsung" },  { "34:23:BA", "Samsung" },
    { "50:01:BB", "Samsung" },  { "84:25:DB", "Samsung" },  { "AC:5F:3E", "Samsung" },
    { "04:CF:8C", "Xiaomi" },   { "28:6C:07", "Xiaomi" },   { "34:CE:00", "Xiaomi" },
    { "50:EC:50", "Xiaomi" },   { "64:CC:2E", "Xiaomi" },   { "78:11:DC", "Xiaomi" },
    { "88:B9:51", "Xiaomi" },   { "98:FA:E3", "Xiaomi" },   { "F8:A4:5F", "Xiaomi" },
    { "00:E0:FC", "Huawei" },   { "28:6E:D4", "Huawei" },   { "48:46:FB", "Huawei" },
    { "3C:5A:B4", "Google" },   { "54:60:09", "Google" },   { "F4:F5:D8", "Google" },
    { "44:65:0D", "Amazon" },   { "74:C2:46", "Amazon" },   { "FC:65:DE", "Amazon" },
    /* Raspberry Pi / Espressif / Synology / QNAP / Realtek / MediaTek / Qualcomm */
    { "B8:27:EB", "Raspberry Pi" }, { "DC:A6:32", "Raspberry Pi" },
    { "E4:5F:01", "Raspberry Pi" }, { "2C:CF:67", "Raspberry Pi" },
    { "24:0A:C4", "Espressif" },    { "30:AE:A4", "Espressif" },
    { "7C:9E:BD", "Espressif" },    { "A4:CF:12", "Espressif" },
    { "C8:C9:A3", "Espressif" },    { "EC:FA:BC", "Espressif" },
    { "00:11:32", "Synology" },     { "90:09:D0", "Synology" },
    { "00:08:9B", "QNAP" },         { "24:5E:BE", "QNAP" },
    { "00:E0:4C", "Realtek" },      { "52:54:99", "Realtek" },
    { "00:0C:E7", "MediaTek" },     { "00:03:7F", "Qualcomm" },
    { "68:09:47", "Network Device" }, { "68:EE:8F", "Network Device" },
    { NULL, NULL }
};

static const char *lookup_oui_vendor(const char *mac) {
    if (!mac || strlen(mac) < 8) return "";
    /* Skip locally administered / randomized MACs (bit 1 of first octet) */
    char hex2[3] = { mac[0], mac[1], '\0' };
    unsigned long b0 = strtoul(hex2, NULL, 16);
    if ((b0 & 0x02UL) != 0) return "";
    for (int i = 0; OUI_TABLE[i].prefix != NULL; i++) {
        if (strncmp(mac, OUI_TABLE[i].prefix, 8) == 0) {
            return OUI_TABLE[i].vendor;
        }
    }
    return "";
}

/* ---------------- Utility Helpers ---------------- */

static int64_t now_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0;
    return (int64_t)ts.tv_sec * 1000LL + (int64_t)ts.tv_nsec / 1000000LL;
}

static const char *proto_name_of(int rank) {
    switch (rank) {
        case PROTO_LLDP: return "LLDP";
        case PROTO_CDP:  return "CDP";
        case PROTO_MNDP: return "MNDP";
        case PROTO_MDNS: return "mDNS";
        case PROTO_NBNS: return "NBNS";
        case PROTO_HTTP: return "HTTP";
        case PROTO_OUI:  return "OUI";
        default:         return "";
    }
}

static void sanitize_text(const char *src, size_t src_len, char *dst, size_t dst_sz) {
    size_t di = 0;
    bool prev_sp = true;
    for (size_t i = 0; i < src_len && di + 1 < dst_sz; i++) {
        unsigned char c = (unsigned char)src[i];
        if (c == '\0') break;
        if (c < 0x20 || c == 0x7f) {
            if (!prev_sp && di > 0 && di + 1 < dst_sz) {
                dst[di++] = ' ';
                prev_sp = true;
            }
            continue;
        }
        if (c == ' ') {
            if (!prev_sp && di > 0) {
                dst[di++] = ' ';
                prev_sp = true;
            }
        } else {
            dst[di++] = (char)c;
            prev_sp = false;
        }
    }
    while (di > 0 && dst[di - 1] == ' ') di--;
    dst[di] = '\0';
}

static bool normalize_mac(const char *raw, char out[18]) {
    if (!raw || strlen(raw) < 17) return false;
    char sep = raw[2];
    if (sep != ':' && sep != '-') return false;
    for (int g = 0; g < 6; g++) {
        int o = g * 3;
        if (!isxdigit((unsigned char)raw[o]) || !isxdigit((unsigned char)raw[o + 1])) return false;
        if (g < 5 && raw[o + 2] != sep) return false;
        out[o]     = (char)toupper((unsigned char)raw[o]);
        out[o + 1] = (char)toupper((unsigned char)raw[o + 1]);
        if (g < 5) out[o + 2] = ':';
    }
    out[17] = '\0';
    return strcmp(out, "00:00:00:00:00:00") != 0;
}

static void mac_bytes_to_str(const uint8_t m[6], char out[18]) {
    snprintf(out, 18, "%02X:%02X:%02X:%02X:%02X:%02X",
             m[0], m[1], m[2], m[3], m[4], m[5]);
}

static bool is_valid_lan_ip(const char *ip, uint32_t *out_be) {
    unsigned a = 0, b = 0, c = 0, d = 0;
    char extra = 0;
    if (sscanf(ip, "%u.%u.%u.%u%c", &a, &b, &c, &d, &extra) != 4) return false;
    if (a > 255 || b > 255 || c > 255 || d > 255) return false;
    if (a == 0 || a == 127 || a >= 224 || d == 255) return false;
    if (out_be) {
        struct in_addr in;
        if (inet_pton(AF_INET, ip, &in) != 1) return false;
        *out_be = in.s_addr;
    }
    return true;
}

static bool is_lan_bridge_dev(const char *dev) {
    if (!dev) return false;
    return strcmp(dev, "br-lan") == 0 || strncmp(dev, "br-lan.", 7) == 0;
}

static char *read_file_all(const char *path, size_t max_bytes, size_t *out_len) {
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return NULL;
    char *buf = (char *)malloc(max_bytes + 1);
    if (!buf) { close(fd); return NULL; }
    size_t total = 0;
    while (total < max_bytes) {
        ssize_t r = read(fd, buf + total, max_bytes - total);
        if (r < 0) {
            if (errno == EINTR) continue;
            free(buf);
            close(fd);
            return NULL;
        }
        if (r == 0) break;
        total += (size_t)r;
    }
    close(fd);
    buf[total] = '\0';
    if (out_len) *out_len = total;
    return buf;
}

static bool write_file_atomic(const char *path, const char *data, size_t len) {
    char tmp[256];
    snprintf(tmp, sizeof(tmp), "%s.tmp.%ld", path, (long)getpid());
    int fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
    if (fd < 0) return false;
    size_t off = 0;
    bool ok = true;
    while (off < len) {
        ssize_t w = write(fd, data + off, len - off);
        if (w < 0) {
            if (errno == EINTR) continue;
            ok = false;
            break;
        }
        off += (size_t)w;
    }
    close(fd);
    if (ok && rename(tmp, path) == 0) return true;
    unlink(tmp);
    return false;
}

/* ---------------- Local MACs, Bridge Slaves & ARP/DHCP Snapshot ---------------- */

static char g_local_macs[MAX_LOCAL_MACS][18];
static int  g_local_mac_cnt = 0;

static void load_local_macs(void) {
    g_local_mac_cnt = 0;
    DIR *d = opendir("/sys/class/net");
    if (!d) return;
    struct dirent *de;
    while ((de = readdir(d)) != NULL && g_local_mac_cnt < MAX_LOCAL_MACS) {
        if (de->d_name[0] == '.') continue;
        char path[128];
        snprintf(path, sizeof(path), "/sys/class/net/%s/address", de->d_name);
        char *raw = read_file_all(path, 64, NULL);
        if (!raw) continue;
        char mac[18];
        if (normalize_mac(raw, mac)) {
            bool dup = false;
            for (int i = 0; i < g_local_mac_cnt; i++) {
                if (strcmp(g_local_macs[i], mac) == 0) { dup = true; break; }
            }
            if (!dup) snprintf(g_local_macs[g_local_mac_cnt++], 18, "%s", mac);
        }
        free(raw);
    }
    closedir(d);
}

static bool is_local_mac(const char *mac) {
    if (!mac || !mac[0]) return false;
    for (int i = 0; i < g_local_mac_cnt; i++) {
        if (strcmp(g_local_macs[i], mac) == 0) return true;
    }
    return false;
}

static BridgeSlave g_slaves[MAX_SLAVES];
static int         g_slave_cnt = 0;

static void load_bridge_slaves(void) {
    g_slave_cnt = 0;
    int s = socket(AF_INET, SOCK_DGRAM, 0);
    DIR *d = opendir("/sys/class/net/br-lan/brif");
    if (d) {
        struct dirent *de;
        while ((de = readdir(d)) != NULL && g_slave_cnt < MAX_SLAVES) {
            if (de->d_name[0] == '.') continue;
            BridgeSlave *sl = &g_slaves[g_slave_cnt];
            memset(sl, 0, sizeof(*sl));
            snprintf(sl->name, sizeof(sl->name), "%s", de->d_name);

            char ppath[128];
            snprintf(ppath, sizeof(ppath), "/sys/class/net/br-lan/brif/%s/port_no", de->d_name);
            char *praw = read_file_all(ppath, 32, NULL);
            if (praw) {
                long pno = strtol(praw, NULL, 0);
                if (pno > 0 && pno <= 65535) sl->port_no = (uint16_t)pno;
                free(praw);
            }

            sl->is_wireless = (strncmp(de->d_name, "phy", 3) == 0 ||
                               strncmp(de->d_name, "wlan", 4) == 0 ||
                               strncmp(de->d_name, "ath", 3) == 0);
            if (!sl->is_wireless) {
                snprintf(ppath, sizeof(ppath), "/sys/class/net/%s/phy80211", de->d_name);
                if (access(ppath, F_OK) == 0) sl->is_wireless = true;
            }

            if (s >= 0) {
                disc_ifreq_t ifr;
                memset(&ifr, 0, sizeof(ifr));
                snprintf(ifr.ifr_name, sizeof(ifr.ifr_name), "%s", de->d_name);
                if (ioctl(s, DISC_SIOCGIFINDEX, &ifr) == 0) {
                    sl->ifindex = ifr.u.ifr_ifindex;
                }
            }
            g_slave_cnt++;
        }
        closedir(d);
    }
    if (s >= 0) close(s);
}

static const char *slave_name_by_ifindex(int32_t ifindex) {
    for (int i = 0; i < g_slave_cnt; i++) {
        if (g_slaves[i].ifindex == ifindex) return g_slaves[i].name;
    }
    return "";
}

static const char *slave_name_by_portno(uint16_t pno) {
    for (int i = 0; i < g_slave_cnt; i++) {
        if (g_slaves[i].port_no == pno && !g_slaves[i].is_wireless) return g_slaves[i].name;
    }
    return "";
}

static uint32_t get_lan_ipv4(void) {
    static const char *const cands[] = { "br-lan.1", "br-lan", "eth2", NULL };
    int s = socket(AF_INET, SOCK_DGRAM, 0);
    if (s < 0) return 0;
    uint32_t ip = 0;
    for (int i = 0; cands[i] != NULL; i++) {
        disc_ifreq_t ifr;
        memset(&ifr, 0, sizeof(ifr));
        snprintf(ifr.ifr_name, sizeof(ifr.ifr_name), "%s", cands[i]);
        if (ioctl(s, DISC_SIOCGIFFLAGS, &ifr) == 0 && (ifr.u.ifr_flags & DISC_IFF_UP)) {
            memset(&ifr, 0, sizeof(ifr));
            snprintf(ifr.ifr_name, sizeof(ifr.ifr_name), "%s", cands[i]);
            if (ioctl(s, DISC_SIOCGIFADDR, &ifr) == 0) {
                ip = ((struct sockaddr_in *)&ifr.u.ifr_addr)->sin_addr.s_addr;
                if (ip != 0) break;
            }
        }
    }
    close(s);
    return ip;
}

static int load_lan_hosts(LanHost *hosts, int max_hosts) {
    int cnt = 0;
    /* 1. Load /proc/net/arp for LAN bridge devices */
    char *arp = read_file_all("/proc/net/arp", 131072, NULL);
    if (arp) {
        char *p = arp;
        bool first = true;
        while (*p && cnt < max_hosts) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) { *nl = '\0'; p = nl + 1; } else p += strlen(p);
            if (first) { first = false; continue; }
            char ip[64], hw[16], flags[16], mac_raw[32], mask[16], dev[32];
            if (sscanf(line, "%63s %15s %15s %31s %15s %31s", ip, hw, flags, mac_raw, mask, dev) == 6) {
                if (strcmp(flags, "0x0") == 0) continue;
                if (!is_lan_bridge_dev(dev)) continue;
                uint32_t ip_be = 0;
                char mac[18];
                if (!is_valid_lan_ip(ip, &ip_be) || !normalize_mac(mac_raw, mac)) continue;
                if (is_local_mac(mac)) continue;

                bool dup = false;
                for (int i = 0; i < cnt; i++) {
                    if (strcmp(hosts[i].ip, ip) == 0) { dup = true; break; }
                }
                if (dup) continue;
                LanHost *h = &hosts[cnt++];
                memset(h, 0, sizeof(*h));
                h->ip_be = ip_be;
                snprintf(h->ip, sizeof(h->ip), "%s", ip);
                snprintf(h->mac, sizeof(h->mac), "%s", mac);
                snprintf(h->dev, sizeof(h->dev), "%s", dev);
            }
        }
        free(arp);
    }

    /* 2. Enrich / add from /tmp/dhcp.leases */
    char *leases = read_file_all("/tmp/dhcp.leases", 65536, NULL);
    if (leases) {
        char *p = leases;
        while (*p) {
            char *line = p;
            char *nl = strchr(p, '\n');
            if (nl) { *nl = '\0'; p = nl + 1; } else p += strlen(p);
            char exp[32], mac_raw[32], ip[64], hname[128];
            if (sscanf(line, "%31s %31s %63s %127s", exp, mac_raw, ip, hname) >= 4) {
                char mac[18];
                uint32_t ip_be = 0;
                if (!normalize_mac(mac_raw, mac) || !is_valid_lan_ip(ip, &ip_be)) continue;
                if (is_local_mac(mac)) continue;
                bool has_name = (hname[0] != '\0' && strcmp(hname, "*") != 0 && strcmp(hname, ip) != 0);

                int idx = -1;
                for (int i = 0; i < cnt; i++) {
                    if (strcmp(hosts[i].mac, mac) == 0 || strcmp(hosts[i].ip, ip) == 0) { idx = i; break; }
                }
                if (idx >= 0) {
                    if (has_name) hosts[idx].has_dhcp_name = true;
                } else if (cnt < max_hosts) {
                    LanHost *h = &hosts[cnt++];
                    memset(h, 0, sizeof(*h));
                    h->ip_be = ip_be;
                    h->has_dhcp_name = has_name;
                    snprintf(h->ip, sizeof(h->ip), "%s", ip);
                    snprintf(h->mac, sizeof(h->mac), "%s", mac);
                    snprintf(h->dev, sizeof(h->dev), "br-lan");
                }
            }
        }
        free(leases);
    }

    /* 3. Enrich local_if from /sys/class/net/br-lan/brforward */
    int fd = open("/sys/class/net/br-lan/brforward", O_RDONLY | O_CLOEXEC);
    if (fd >= 0) {
        disc_fdb_entry_t chunk[64];
        for (;;) {
            ssize_t r = read(fd, chunk, sizeof(chunk));
            if (r < (ssize_t)sizeof(disc_fdb_entry_t)) break;
            int nrec = (int)(r / (ssize_t)sizeof(disc_fdb_entry_t));
            for (int i = 0; i < nrec; i++) {
                if (chunk[i].is_local != 0) continue;
                uint16_t pno = (uint16_t)chunk[i].port_no | (uint16_t)((uint16_t)chunk[i].port_hi << 8);
                const char *ifn = slave_name_by_portno(pno);
                if (!ifn[0]) continue;
                char mac[18];
                mac_bytes_to_str(chunk[i].mac_addr, mac);
                for (int j = 0; j < cnt; j++) {
                    if (strcmp(hosts[j].mac, mac) == 0) {
                        snprintf(hosts[j].local_if, sizeof(hosts[j].local_if), "%s", ifn);
                    }
                }
            }
        }
        close(fd);
    }
    return cnt;
}

/* ---------------- Neighbor Table & Merging ---------------- */

static Neighbor g_neighbors[MAX_NEIGHBORS];
static bool     g_dirty = false;

static Neighbor *find_or_alloc_neighbor(const char *mac, const char *ip) {
    /* Match by MAC first, then IP */
    if (mac && mac[0]) {
        for (int i = 0; i < MAX_NEIGHBORS; i++) {
            if (g_neighbors[i].used && g_neighbors[i].mac[0] && strcmp(g_neighbors[i].mac, mac) == 0) {
                return &g_neighbors[i];
            }
        }
    }
    if (ip && ip[0]) {
        for (int i = 0; i < MAX_NEIGHBORS; i++) {
            if (g_neighbors[i].used && g_neighbors[i].ip[0] && strcmp(g_neighbors[i].ip, ip) == 0) {
                if (!mac || !mac[0] || !g_neighbors[i].mac[0] || strcmp(g_neighbors[i].mac, mac) == 0) {
                    return &g_neighbors[i];
                }
            }
        }
    }
    int oldest_idx = -1;
    int64_t oldest_ts = 0;
    for (int i = 0; i < MAX_NEIGHBORS; i++) {
        if (!g_neighbors[i].used) {
            memset(&g_neighbors[i], 0, sizeof(g_neighbors[i]));
            g_neighbors[i].used = true;
            return &g_neighbors[i];
        }
        if (oldest_idx < 0 || g_neighbors[i].last_seen < oldest_ts) {
            oldest_idx = i;
            oldest_ts = g_neighbors[i].last_seen;
        }
    }
    if (oldest_idx >= 0) {
        memset(&g_neighbors[oldest_idx], 0, sizeof(g_neighbors[oldest_idx]));
        g_neighbors[oldest_idx].used = true;
        return &g_neighbors[oldest_idx];
    }
    return NULL;
}

static void upsert_neighbor(const char *mac, const char *ip, int proto_rank,
                            const char *name, const char *model, const char *sys_desc,
                            const char *remote_port, const char *local_if) {
    if (mac && is_local_mac(mac)) return;
    if ((!mac || !mac[0]) && (!ip || !ip[0])) return;

    Neighbor *n = find_or_alloc_neighbor(mac, ip);
    if (!n) return;

    n->last_seen = (int64_t)time(NULL);
    if (mac && mac[0] && !n->mac[0]) snprintf(n->mac, sizeof(n->mac), "%s", mac);
    if (ip && ip[0] && (!n->ip[0] || proto_rank >= n->proto_rank)) {
        snprintf(n->ip, sizeof(n->ip), "%s", ip);
    }
    if (local_if && local_if[0] && (!n->local_if[0] || proto_rank >= PROTO_MNDP)) {
        snprintf(n->local_if, sizeof(n->local_if), "%s", local_if);
    }
    if (n->mac[0] && !n->vendor[0]) {
        const char *v = lookup_oui_vendor(n->mac);
        if (v[0]) snprintf(n->vendor, sizeof(n->vendor), "%s", v);
    }

    if (proto_rank >= n->proto_rank) {
        if (name && name[0]) {
            snprintf(n->name, sizeof(n->name), "%s", name);
            n->proto_rank = proto_rank;
            snprintf(n->proto, sizeof(n->proto), "%s", proto_name_of(proto_rank));
        } else if (proto_rank > n->proto_rank && (model && model[0])) {
            n->proto_rank = proto_rank;
            snprintf(n->proto, sizeof(n->proto), "%s", proto_name_of(proto_rank));
        } else if (n->proto_rank == PROTO_NONE && proto_rank == PROTO_OUI && n->vendor[0]) {
            n->proto_rank = PROTO_OUI;
            snprintf(n->proto, sizeof(n->proto), "OUI");
        }
    }
    if (model && model[0] && (!n->model[0] || proto_rank >= n->proto_rank)) {
        snprintf(n->model, sizeof(n->model), "%s", model);
    }
    if (sys_desc && sys_desc[0] && (!n->system_desc[0] || proto_rank >= n->proto_rank)) {
        snprintf(n->system_desc, sizeof(n->system_desc), "%s", sys_desc);
    }
    if (remote_port && remote_port[0] && (!n->remote_port[0] || proto_rank >= n->proto_rank)) {
        snprintf(n->remote_port, sizeof(n->remote_port), "%s", remote_port);
    }
    g_dirty = true;
}

static void correlate_with_lan_hosts(const LanHost *hosts, int hcnt) {
    for (int i = 0; i < hcnt; i++) {
        const LanHost *h = &hosts[i];
        /* Merge any IP-only or MAC-only entries and ensure OUI vendor is populated */
        for (int j = 0; j < MAX_NEIGHBORS; j++) {
            Neighbor *n = &g_neighbors[j];
            if (!n->used) continue;
            if (n->mac[0] && strcmp(n->mac, h->mac) == 0) {
                if (!n->ip[0]) snprintf(n->ip, sizeof(n->ip), "%s", h->ip);
                if (!n->local_if[0] && h->local_if[0]) snprintf(n->local_if, sizeof(n->local_if), "%s", h->local_if);
            } else if (!n->mac[0] && n->ip[0] && strcmp(n->ip, h->ip) == 0) {
                snprintf(n->mac, sizeof(n->mac), "%s", h->mac);
                if (!n->local_if[0] && h->local_if[0]) snprintf(n->local_if, sizeof(n->local_if), "%s", h->local_if);
                if (!n->vendor[0]) {
                    const char *v = lookup_oui_vendor(n->mac);
                    if (v[0]) snprintf(n->vendor, sizeof(n->vendor), "%s", v);
                }
            }
        }
        const char *v = lookup_oui_vendor(h->mac);
        if (v[0]) {
            upsert_neighbor(h->mac, h->ip, PROTO_OUI, NULL, NULL, NULL, NULL, h->local_if);
        }
    }
}

/* ---------------- 1. LLDP Parser (EtherType 0x88cc) ---------------- */

static void handle_lldp_packet(const uint8_t *buf, size_t len, const char *local_if) {
    if (len < 16) return;
    /* Check Ethernet header */
    uint16_t etype = (uint16_t)((buf[12] << 8) | buf[13]);
    size_t off = 14;
    if (etype == 0x8100 && len >= 20) { /* 802.1Q VLAN tag */
        etype = (uint16_t)((buf[16] << 8) | buf[17]);
        off = 18;
    }
    if (etype != ETH_P_LLDP) return;

    char src_mac[18], chassis_mac[18] = "", mgmt_ip[24] = "";
    char sys_name[96] = "", sys_desc[192] = "", port_id[64] = "", port_desc[64] = "";
    mac_bytes_to_str(buf + 6, src_mac);

    while (off + 2 <= len) {
        uint8_t t = (uint8_t)((buf[off] >> 1) & 0x7FU);
        size_t l = (size_t)(((buf[off] & 0x01U) << 8) | buf[off + 1]);
        off += 2;
        if (t == 0) break; /* End of LLDPDU */
        if (off + l > len) break;
        const uint8_t *v = buf + off;

        if (t == 1 && l >= 2) { /* Chassis ID */
            if (v[0] == 4 && l == 7) {
                mac_bytes_to_str(v + 1, chassis_mac);
            } else if (v[0] == 5 && l == 6 && v[1] == 1) {
                snprintf(mgmt_ip, sizeof(mgmt_ip), "%u.%u.%u.%u", v[2], v[3], v[4], v[5]);
            }
        } else if (t == 2 && l >= 2) { /* Port ID */
            if (v[0] == 3 && l == 7) {
                mac_bytes_to_str(v + 1, port_id);
            } else {
                sanitize_text((const char *)(v + 1), l - 1, port_id, sizeof(port_id));
            }
        } else if (t == 4 && l > 0) { /* Port Description */
            sanitize_text((const char *)v, l, port_desc, sizeof(port_desc));
        } else if (t == 5 && l > 0) { /* System Name */
            sanitize_text((const char *)v, l, sys_name, sizeof(sys_name));
        } else if (t == 6 && l > 0) { /* System Description */
            sanitize_text((const char *)v, l, sys_desc, sizeof(sys_desc));
        } else if (t == 8 && l >= 6) { /* Management Address */
            uint8_t alen = v[0];
            if (alen == 5 && v[1] == 1 && 1 + alen <= l) {
                snprintf(mgmt_ip, sizeof(mgmt_ip), "%u.%u.%u.%u", v[2], v[3], v[4], v[5]);
            }
        }
        off += l;
    }

    const char *use_mac = chassis_mac[0] ? chassis_mac : src_mac;
    const char *use_port = port_desc[0] ? port_desc : port_id;
    char model[96] = "";
    if (sys_desc[0]) {
        /* First comma/newline-separated phrase as concise model */
        size_t ml = strcspn(sys_desc, ",;");
        if (ml > 60) ml = 60;
        sanitize_text(sys_desc, ml, model, sizeof(model));
    }
    if (sys_name[0] || sys_desc[0]) {
        upsert_neighbor(use_mac, mgmt_ip, PROTO_LLDP, sys_name, model, sys_desc, use_port, local_if);
    }
}

/* ---------------- 2. CDP Parser (802.2 LLC/SNAP 0x2000) ---------------- */

static void handle_cdp_packet(const uint8_t *buf, size_t len, const char *local_if) {
    if (len < 26) return;
    static const uint8_t cdp_dst[6] = { 0x01, 0x00, 0x0C, 0xCC, 0xCC, 0xCC };
    if (memcmp(buf, cdp_dst, 6) != 0) return;

    size_t off = 14;
    uint16_t len_or_type = (uint16_t)((buf[12] << 8) | buf[13]);
    if (len_or_type == 0x8100 && len >= 30) off = 18;
    /* Expect LLC AA AA 03 + SNAP OUI 00 00 0C + PID 20 00 */
    if (off + 12 > len) return;
    if (buf[off] != 0xAA || buf[off + 1] != 0xAA || buf[off + 2] != 0x03 ||
        buf[off + 3] != 0x00 || buf[off + 4] != 0x00 || buf[off + 5] != 0x0C ||
        buf[off + 6] != 0x20 || buf[off + 7] != 0x00) {
        return;
    }
    off += 8; /* skip LLC/SNAP */
    off += 4; /* skip CDP version(1), ttl(1), checksum(2) */

    char src_mac[18], ip[24] = "", dev_id[96] = "", port_id[64] = "", platform[96] = "", sw_ver[192] = "";
    mac_bytes_to_str(buf + 6, src_mac);

    while (off + 4 <= len) {
        uint16_t t = (uint16_t)((buf[off] << 8) | buf[off + 1]);
        uint16_t l = (uint16_t)((buf[off + 2] << 8) | buf[off + 3]);
        if (l < 4 || off + l > len) break;
        const uint8_t *v = buf + off + 4;
        size_t vlen = (size_t)(l - 4);

        if (t == 0x0001) { /* Device ID */
            sanitize_text((const char *)v, vlen, dev_id, sizeof(dev_id));
        } else if (t == 0x0002 && vlen >= 13) { /* Addresses */
            uint32_t cnt = ((uint32_t)v[0] << 24) | ((uint32_t)v[1] << 16) | ((uint32_t)v[2] << 8) | v[3];
            size_t ao = 4;
            for (uint32_t k = 0; k < cnt && ao + 4 <= vlen; k++) {
                uint8_t ptype = v[ao];
                uint8_t plen = v[ao + 1];
                if (ao + 2 + plen + 2 > vlen) break;
                uint8_t proto = (plen == 1) ? v[ao + 2] : 0;
                uint16_t alen = (uint16_t)((v[ao + 2 + plen] << 8) | v[ao + 2 + plen + 1]);
                size_t astart = ao + 2 + plen + 2;
                if (astart + alen > vlen) break;
                if (ptype == 1 && plen == 1 && proto == 0xCC && alen == 4 && !ip[0]) {
                    snprintf(ip, sizeof(ip), "%u.%u.%u.%u", v[astart], v[astart + 1], v[astart + 2], v[astart + 3]);
                }
                ao = astart + alen;
            }
        } else if (t == 0x0003) { /* Port ID */
            sanitize_text((const char *)v, vlen, port_id, sizeof(port_id));
        } else if (t == 0x0005) { /* Software Version */
            sanitize_text((const char *)v, vlen, sw_ver, sizeof(sw_ver));
        } else if (t == 0x0006) { /* Platform */
            sanitize_text((const char *)v, vlen, platform, sizeof(platform));
        }
        off += l;
    }

    if (dev_id[0] || platform[0]) {
        upsert_neighbor(src_mac, ip, PROTO_CDP, dev_id, platform, sw_ver, port_id, local_if);
    }
}

/* ---------------- 3. MNDP Parser (UDP :5678) ---------------- */

static void handle_mndp_packet(const uint8_t *buf, size_t len, const char *sender_ip) {
    if (len < 8) return;
    size_t off = 4; /* header(2) + seq(2) */
    char mac[18] = "", identity[96] = "", version[192] = "", platform[64] = "", board[64] = "", ifname[64] = "";

    while (off + 4 <= len) {
        uint16_t t = (uint16_t)((buf[off] << 8) | buf[off + 1]);
        uint16_t l = (uint16_t)((buf[off + 2] << 8) | buf[off + 3]);
        off += 4;
        if (off + l > len) break;
        const uint8_t *v = buf + off;
        if (t == 1 && l == 6) mac_bytes_to_str(v, mac);
        else if (t == 5)  sanitize_text((const char *)v, l, identity, sizeof(identity));
        else if (t == 7)  sanitize_text((const char *)v, l, version, sizeof(version));
        else if (t == 8)  sanitize_text((const char *)v, l, platform, sizeof(platform));
        else if (t == 12) sanitize_text((const char *)v, l, board, sizeof(board));
        else if (t == 14) sanitize_text((const char *)v, l, ifname, sizeof(ifname));
        off += l;
    }

    char model[96] = "";
    if (platform[0] && board[0]) snprintf(model, sizeof(model), "%s %s", platform, board);
    else if (board[0]) snprintf(model, sizeof(model), "%s", board);
    else if (platform[0]) snprintf(model, sizeof(model), "%s", platform);

    if (identity[0] || model[0]) {
        upsert_neighbor(mac, sender_ip, PROTO_MNDP, identity, model, version, ifname, NULL);
    }
}

/* ---------------- 4. mDNS Listener & Active Reverse PTR (UDP :5353) ---------------- */

static size_t dns_read_name(const uint8_t *pkt, size_t plen, size_t off, char *out, size_t out_sz) {
    size_t orig_end = 0;
    size_t oi = 0;
    int jumps = 0;
    while (off < plen && jumps < 16) {
        uint8_t l = pkt[off];
        if (l == 0) {
            off++;
            if (!orig_end) orig_end = off;
            break;
        }
        if ((l & 0xC0) == 0xC0) {
            if (off + 1 >= plen) return plen;
            if (!orig_end) orig_end = off + 2;
            off = (size_t)(((l & 0x3FU) << 8) | pkt[off + 1]);
            jumps++;
            continue;
        }
        off++;
        if (off + l > plen) return plen;
        if (oi > 0 && oi + 1 < out_sz) out[oi++] = '.';
        for (uint8_t i = 0; i < l && oi + 1 < out_sz; i++) {
            out[oi++] = (char)pkt[off + i];
        }
        off += l;
    }
    out[oi] = '\0';
    return orig_end ? orig_end : off;
}

static void strip_local_suffix(char *name) {
    size_t l = strlen(name);
    if (l > 6 && strcasecmp(name + l - 6, ".local") == 0) {
        name[l - 6] = '\0';
    }
}

static bool parse_arpa_ip(const char *arpa, char out_ip[24]) {
    unsigned d = 0, c = 0, b = 0, a = 0;
    char tail[32] = "";
    if (sscanf(arpa, "%u.%u.%u.%u.%31s", &d, &c, &b, &a, tail) == 5 &&
        strcasecmp(tail, "in-addr.arpa") == 0 && a <= 255 && b <= 255 && c <= 255 && d <= 255) {
        snprintf(out_ip, 24, "%u.%u.%u.%u", a, b, c, d);
        return true;
    }
    return false;
}

static void handle_mdns_packet(const uint8_t *pkt, size_t plen, const char *sender_ip) {
    if (plen < 12) return;
    uint16_t flags = (uint16_t)((pkt[2] << 8) | pkt[3]);
    if ((flags & 0x8000U) == 0) return; /* only responses (QR=1) */

    uint16_t qd = (uint16_t)((pkt[4] << 8) | pkt[5]);
    uint16_t an = (uint16_t)((pkt[6] << 8) | pkt[7]);
    uint16_t ns = (uint16_t)((pkt[8] << 8) | pkt[9]);
    uint16_t ar = (uint16_t)((pkt[10] << 8) | pkt[11]);

    size_t off = 12;
    char tmp[192];
    for (uint16_t i = 0; i < qd && off < plen; i++) {
        off = dns_read_name(pkt, plen, off, tmp, sizeof(tmp));
        off += 4;
    }

    uint32_t total_rr = (uint32_t)an + ns + ar;
    for (uint32_t i = 0; i < total_rr && off + 10 <= plen; i++) {
        char rr_name[192];
        off = dns_read_name(pkt, plen, off, rr_name, sizeof(rr_name));
        if (off + 10 > plen) break;
        uint16_t rtype = (uint16_t)((pkt[off] << 8) | pkt[off + 1]);
        uint16_t rdlen = (uint16_t)((pkt[off + 8] << 8) | pkt[off + 9]);
        off += 10;
        if (off + rdlen > plen) break;

        if (rtype == 1 && rdlen == 4) { /* A record */
            char ip[24];
            snprintf(ip, sizeof(ip), "%u.%u.%u.%u", pkt[off], pkt[off + 1], pkt[off + 2], pkt[off + 3]);
            if (is_valid_lan_ip(ip, NULL) && strstr(rr_name, ".local")) {
                strip_local_suffix(rr_name);
                char clean[96];
                sanitize_text(rr_name, strlen(rr_name), clean, sizeof(clean));
                if (clean[0] && !strchr(clean, '_')) {
                    upsert_neighbor(NULL, ip, PROTO_MDNS, clean, NULL, NULL, NULL, NULL);
                }
            }
        } else if (rtype == 12) { /* PTR record (reverse in-addr.arpa) */
            char rev_ip[24];
            if (parse_arpa_ip(rr_name, rev_ip)) {
                char target[192];
                dns_read_name(pkt, plen, off, target, sizeof(target));
                strip_local_suffix(target);
                char clean[96];
                sanitize_text(target, strlen(target), clean, sizeof(clean));
                if (clean[0]) {
                    upsert_neighbor(NULL, rev_ip, PROTO_MDNS, clean, NULL, NULL, NULL, NULL);
                }
            }
        } else if (rtype == 16 && rdlen > 1 && sender_ip && sender_ip[0]) { /* TXT record: model= / md= */
            size_t to = off;
            while (to < off + rdlen) {
                uint8_t sl = pkt[to++];
                if (to + sl > off + rdlen) break;
                const char *kv = (const char *)(pkt + to);
                if (sl > 6 && strncasecmp(kv, "model=", 6) == 0) {
                    char mod[96];
                    sanitize_text(kv + 6, sl - 6, mod, sizeof(mod));
                    if (mod[0]) upsert_neighbor(NULL, sender_ip, PROTO_MDNS, NULL, mod, NULL, NULL, NULL);
                } else if (sl > 3 && strncasecmp(kv, "md=", 3) == 0) {
                    char mod[96];
                    sanitize_text(kv + 3, sl - 3, mod, sizeof(mod));
                    if (mod[0]) upsert_neighbor(NULL, sender_ip, PROTO_MDNS, NULL, mod, NULL, NULL, NULL);
                }
                to += sl;
            }
        }
        off += rdlen;
    }
}

static void send_mdns_reverse_ptr(int fd, const char *ip) {
    unsigned a = 0, b = 0, c = 0, d = 0;
    if (sscanf(ip, "%u.%u.%u.%u", &a, &b, &c, &d) != 4) return;
    char qname[64];
    snprintf(qname, sizeof(qname), "%u.%u.%u.%u.in-addr.arpa", d, c, b, a);

    uint8_t pkt[128];
    memset(pkt, 0, sizeof(pkt));
    pkt[5] = 0x01; /* QDCOUNT=1 */
    size_t pos = 12;
    const char *p = qname;
    while (*p && pos + 6 < sizeof(pkt)) {
        const char *dot = strchr(p, '.');
        size_t l = dot ? (size_t)(dot - p) : strlen(p);
        if (l == 0 || l > 63 || pos + 1 + l + 5 >= sizeof(pkt)) return;
        pkt[pos++] = (uint8_t)l;
        memcpy(pkt + pos, p, l);
        pos += l;
        if (!dot) break;
        p = dot + 1;
    }
    pkt[pos++] = 0x00;
    pkt[pos++] = 0x00; pkt[pos++] = 0x0C; /* QTYPE=PTR */
    pkt[pos++] = 0x00; pkt[pos++] = 0x01; /* QCLASS=IN */

    struct sockaddr_in dst;
    memset(&dst, 0, sizeof(dst));
    dst.sin_family = AF_INET;
    dst.sin_port = htons(5353);
    inet_pton(AF_INET, "224.0.0.251", &dst.sin_addr);
    (void)sendto(fd, pkt, pos, 0, (struct sockaddr *)&dst, sizeof(dst));
}

/* ---------------- 5. NetBIOS NBSTAT Probe (UDP :137) ---------------- */

static void send_nbstat_query(int fd, uint32_t ip_be, uint16_t txid) {
    static const uint8_t tmpl[50] = {
        0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x20, 'C','K','A','A','A','A','A','A','A','A','A','A','A','A','A','A',
              'A','A','A','A','A','A','A','A','A','A','A','A','A','A','A','A',
        0x00, 0x00, 0x21, 0x00, 0x01
    };
    uint8_t pkt[50];
    memcpy(pkt, tmpl, sizeof(pkt));
    pkt[0] = (uint8_t)(txid >> 8);
    pkt[1] = (uint8_t)(txid & 0xFF);

    struct sockaddr_in dst;
    memset(&dst, 0, sizeof(dst));
    dst.sin_family = AF_INET;
    dst.sin_port = htons(137);
    dst.sin_addr.s_addr = ip_be;
    (void)sendto(fd, pkt, sizeof(pkt), 0, (struct sockaddr *)&dst, sizeof(dst));
}

static void handle_nbstat_reply(const uint8_t *buf, size_t len, const char *sender_ip) {
    if (len < 57) return;
    /* Header(12) + Name(34) + Type(2) + Class(2) + TTL(4) + RDLen(2) + NumNames(1) = 57 */
    size_t off = 12;
    while (off < len && buf[off] != 0) {
        if ((buf[off] & 0xC0) == 0xC0) { off += 2; break; }
        off += 1 + buf[off];
    }
    if (off < len && buf[off] == 0) off++;
    off += 10; /* Type(2) + Class(2) + TTL(4) + RDLen(2) */
    if (off >= len) return;
    uint8_t ncnt = buf[off++];
    if (ncnt == 0 || ncnt > 64) return;

    char chosen[32] = "";
    for (uint8_t i = 0; i < ncnt && off + 18 <= len; i++, off += 18) {
        uint8_t suffix = buf[off + 15];
        uint16_t flags = (uint16_t)((buf[off + 16] << 8) | buf[off + 17]);
        bool is_group = (flags & 0x8000U) != 0;
        if (!is_group && (suffix == 0x00 || suffix == 0x20)) {
            char cand[20];
            sanitize_text((const char *)(buf + off), 15, cand, sizeof(cand));
            if (cand[0] && cand[0] != '*') {
                snprintf(chosen, sizeof(chosen), "%s", cand);
                if (suffix == 0x00) break;
            }
        }
    }
    if (chosen[0]) {
        upsert_neighbor(NULL, sender_ip, PROTO_NBNS, chosen, NULL, NULL, NULL, NULL);
    }
}

/* ---------------- 6. Lightweight HTTP <title> Probe (:80 & :18789) ---------------- */

typedef struct {
    size_t   req_len;
    size_t   req_off;
    size_t   resp_len;
    int      fd;
    int      state; /* 1=conn, 2=write, 3=read, 4=done */
    uint16_t port;
    char     ip[24];
    char     mac[18];
    char     local_if[24];
    char     req[192];
    char     resp[HTTP_READ_MAX];
} HttpProbe;

static bool is_generic_title(const char *t) {
    if (!t || strlen(t) < 2) return true;
    static const char *const bad[] = {
        "index", "404", "403", "401", "301", "302", "502", "503",
        "error", "redirect", "loading", "login", "log in", "sign in",
        "untitled", "welcome to nginx", "apache", "moved permanently",
        "found", "bad gateway", "not found", "forbidden", "document",
        NULL
    };
    for (int i = 0; bad[i] != NULL; i++) {
        if (strcasecmp(t, bad[i]) == 0) return true;
        if (strncasecmp(t, "404 ", 4) == 0 || strncasecmp(t, "403 ", 4) == 0 ||
            strncasecmp(t, "301 ", 4) == 0 || strncasecmp(t, "302 ", 4) == 0) return true;
    }
    return false;
}

static bool extract_html_title(const char *html, size_t len, char *out, size_t out_sz) {
    out[0] = '\0';
    if (!html || len < 15) return false;

    /* Case-insensitive search for <title */
    const char *start = NULL;
    for (size_t i = 0; i + 7 < len; i++) {
        if (html[i] == '<' && strncasecmp(html + i + 1, "title", 5) == 0 &&
            (html[i + 6] == '>' || isspace((unsigned char)html[i + 6]))) {
            const char *gt = memchr(html + i + 6, '>', len - (i + 6));
            if (gt) { start = gt + 1; break; }
        }
    }
    if (!start) return false;

    const char *end = NULL;
    size_t rem = (size_t)((html + len) - start);
    for (size_t i = 0; i + 7 < rem; i++) {
        if (start[i] == '<' && start[i + 1] == '/' && strncasecmp(start + i + 2, "title", 5) == 0) {
            end = start + i;
            break;
        }
    }
    if (!end || end <= start) return false;

    /* Decode common HTML entities + collapse whitespace */
    char raw[256];
    size_t ri = 0;
    for (const char *p = start; p < end && ri + 1 < sizeof(raw); ) {
        if (*p == '&') {
            if (strncasecmp(p, "&amp;", 5) == 0) { raw[ri++] = '&'; p += 5; continue; }
            if (strncasecmp(p, "&lt;", 4) == 0)  { raw[ri++] = '<'; p += 4; continue; }
            if (strncasecmp(p, "&gt;", 4) == 0)  { raw[ri++] = '>'; p += 4; continue; }
            if (strncasecmp(p, "&quot;", 6) == 0){ raw[ri++] = '"'; p += 6; continue; }
            if (strncasecmp(p, "&#39;", 5) == 0) { raw[ri++] = '\''; p += 5; continue; }
            if (strncasecmp(p, "&nbsp;", 6) == 0){ raw[ri++] = ' '; p += 6; continue; }
            if (strncasecmp(p, "&mdash;", 7) == 0 || strncasecmp(p, "&ndash;", 7) == 0) {
                raw[ri++] = '-'; p += 7; continue;
            }
        }
        raw[ri++] = *p++;
    }
    raw[ri] = '\0';
    sanitize_text(raw, ri, out, out_sz);
    return !is_generic_title(out);
}

static bool host_already_named(const LanHost *h) {
    if (h->has_dhcp_name) return true;
    for (int i = 0; i < MAX_NEIGHBORS; i++) {
        if (!g_neighbors[i].used) continue;
        bool match = (g_neighbors[i].mac[0] && strcmp(g_neighbors[i].mac, h->mac) == 0) ||
                     (g_neighbors[i].ip[0] && strcmp(g_neighbors[i].ip, h->ip) == 0);
        if (match && g_neighbors[i].name[0] && g_neighbors[i].proto_rank >= PROTO_HTTP) {
            return true;
        }
    }
    return false;
}

static void run_http_title_sweep(const LanHost *hosts, int hcnt) {
    static const uint16_t ports[2] = { 80, 18789 };
    HttpProbe *probes = (HttpProbe *)calloc(64, sizeof(HttpProbe));
    if (!probes) return;
    int pcnt = 0;

    for (int i = 0; i < hcnt && pcnt < 64; i++) {
        if (host_already_named(&hosts[i])) continue;
        for (int pi = 0; pi < 2 && pcnt < 64; pi++) {
            int sfd = socket(AF_INET, SOCK_STREAM, 0);
            if (sfd < 0) continue;
            int fl = fcntl(sfd, F_GETFL, 0);
            if (fl >= 0) (void)fcntl(sfd, F_SETFL, fl | O_NONBLOCK);

            struct sockaddr_in dst;
            memset(&dst, 0, sizeof(dst));
            dst.sin_family = AF_INET;
            dst.sin_port = htons(ports[pi]);
            dst.sin_addr.s_addr = hosts[i].ip_be;

            int rc = connect(sfd, (struct sockaddr *)&dst, sizeof(dst));
            if (rc == 0 || (rc < 0 && errno == EINPROGRESS)) {
                HttpProbe *pr = &probes[pcnt++];
                pr->fd = sfd;
                pr->state = (rc == 0) ? 2 : 1;
                pr->port = ports[pi];
                snprintf(pr->ip, sizeof(pr->ip), "%s", hosts[i].ip);
                snprintf(pr->mac, sizeof(pr->mac), "%s", hosts[i].mac);
                snprintf(pr->local_if, sizeof(pr->local_if), "%s", hosts[i].local_if);
                int n = snprintf(pr->req, sizeof(pr->req),
                                 "GET / HTTP/1.0\r\nHost: %s\r\nUser-Agent: openwrt-discover/1.0\r\nConnection: close\r\n\r\n",
                                 pr->ip);
                pr->req_len = (n > 0) ? (size_t)n : 0;
            } else {
                close(sfd);
            }
        }
    }

    int64_t deadline = now_ms() + HTTP_PROBE_BUDGET_MS;
    for (;;) {
        int64_t rem = deadline - now_ms();
        if (rem <= 0) break;
        struct pollfd pfds[64];
        int pmap[64];
        int nfds = 0;
        for (int i = 0; i < pcnt; i++) {
            if (probes[i].fd >= 0 && probes[i].state >= 1 && probes[i].state <= 3) {
                pfds[nfds].fd = probes[i].fd;
                pfds[nfds].events = (probes[i].state == 3) ? POLLIN : POLLOUT;
                pfds[nfds].revents = 0;
                pmap[nfds] = i;
                nfds++;
            }
        }
        if (nfds == 0) break;
        int pr = poll(pfds, (nfds_t)nfds, (int)rem);
        if (pr <= 0) {
            if (pr < 0 && errno == EINTR) continue;
            break;
        }
        for (int k = 0; k < nfds; k++) {
            if (!pfds[k].revents) continue;
            HttpProbe *hp = &probes[pmap[k]];
            if (hp->state == 1) {
                int err = 0;
                socklen_t el = sizeof(err);
                if (getsockopt(hp->fd, SOL_SOCKET, SO_ERROR, &err, &el) < 0 || err != 0) {
                    close(hp->fd); hp->fd = -1; hp->state = 4;
                } else {
                    hp->state = 2;
                }
            } else if (hp->state == 2) {
                while (hp->req_off < hp->req_len) {
                    ssize_t w = send(hp->fd, hp->req + hp->req_off, hp->req_len - hp->req_off, MSG_NOSIGNAL);
                    if (w > 0) hp->req_off += (size_t)w;
                    else if (w < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) break;
                    else { close(hp->fd); hp->fd = -1; hp->state = 4; break; }
                }
                if (hp->state == 2 && hp->req_off >= hp->req_len) hp->state = 3;
            } else if (hp->state == 3) {
                for (;;) {
                    if (hp->resp_len + 1 >= sizeof(hp->resp)) {
                        close(hp->fd); hp->fd = -1; hp->state = 4; break;
                    }
                    ssize_t r = recv(hp->fd, hp->resp + hp->resp_len, sizeof(hp->resp) - 1 - hp->resp_len, 0);
                    if (r > 0) hp->resp_len += (size_t)r;
                    else if (r == 0) { close(hp->fd); hp->fd = -1; hp->state = 4; break; }
                    else if (errno == EAGAIN || errno == EWOULDBLOCK) break;
                    else { close(hp->fd); hp->fd = -1; hp->state = 4; break; }
                }
            }
        }
    }

    for (int i = 0; i < pcnt; i++) {
        if (probes[i].fd >= 0) close(probes[i].fd);
        if (probes[i].resp_len > 20) {
            probes[i].resp[probes[i].resp_len] = '\0';
            char title[96];
            if (extract_html_title(probes[i].resp, probes[i].resp_len, title, sizeof(title))) {
                upsert_neighbor(probes[i].mac, probes[i].ip, PROTO_HTTP, title, NULL, NULL, NULL, probes[i].local_if);
            }
        }
    }
    free(probes);
}

/* ---------------- JSON Output ---------------- */

typedef struct {
    char  *data;
    size_t len;
    size_t cap;
} JBuf;

static void jb_reserve(JBuf *b, size_t extra) {
    if (b->len + extra + 1 <= b->cap) return;
    size_t nc = b->cap ? b->cap * 2 : 8192;
    while (nc < b->len + extra + 1) nc *= 2;
    char *nb = (char *)realloc(b->data, nc);
    if (!nb) _exit(1);
    b->data = nb;
    b->cap = nc;
}

static void jb_puts(JBuf *b, const char *s) {
    size_t n = strlen(s);
    jb_reserve(b, n);
    memcpy(b->data + b->len, s, n);
    b->len += n;
    b->data[b->len] = '\0';
}

static void jb_putc(JBuf *b, char c) {
    jb_reserve(b, 1);
    b->data[b->len++] = c;
    b->data[b->len] = '\0';
}

static void jb_put_jstr(JBuf *b, const char *s) {
    jb_putc(b, '"');
    if (s) {
        for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
            unsigned char c = *p;
            if (c == '"') jb_puts(b, "\\\"");
            else if (c == '\\') jb_puts(b, "\\\\");
            else if (c == '\n') jb_puts(b, "\\n");
            else if (c == '\r') jb_puts(b, "\\r");
            else if (c == '\t') jb_puts(b, "\\t");
            else if (c < 0x20) {
                char e[8];
                snprintf(e, sizeof(e), "\\u%04x", (unsigned)c);
                jb_puts(b, e);
            } else {
                jb_putc(b, (char)c);
            }
        }
    }
    jb_putc(b, '"');
}

static void flush_neighbors_json(const char *out_path, bool also_stdout) {
    int64_t now_s = (int64_t)time(NULL);
    JBuf jb = { .data = (char *)malloc(8192), .len = 0, .cap = 8192 };
    if (!jb.data) return;
    jb.data[0] = '\0';

    char head[64];
    snprintf(head, sizeof(head), "{\"updatedAt\":%lld,\"neighbors\":[", (long long)now_s);
    jb_puts(&jb, head);

    int emitted = 0;
    for (int i = 0; i < MAX_NEIGHBORS; i++) {
        Neighbor *n = &g_neighbors[i];
        if (!n->used) continue;
        if (now_s - n->last_seen > ENTRY_EXPIRE_SEC) {
            n->used = false;
            continue;
        }
        if (!n->name[0] && !n->vendor[0] && !n->model[0]) continue;
        if (emitted > 0) jb_putc(&jb, ',');

        jb_puts(&jb, "{\"mac\":");        jb_put_jstr(&jb, n->mac);
        jb_puts(&jb, ",\"ip\":");          jb_put_jstr(&jb, n->ip);
        jb_puts(&jb, ",\"name\":");        jb_put_jstr(&jb, n->name);
        jb_puts(&jb, ",\"proto\":");       jb_put_jstr(&jb, n->proto);
        jb_puts(&jb, ",\"model\":");       jb_put_jstr(&jb, n->model);
        jb_puts(&jb, ",\"systemDesc\":");  jb_put_jstr(&jb, n->system_desc);
        jb_puts(&jb, ",\"remotePort\":");  jb_put_jstr(&jb, n->remote_port);
        jb_puts(&jb, ",\"localIf\":");     jb_put_jstr(&jb, n->local_if);
        jb_puts(&jb, ",\"vendor\":");      jb_put_jstr(&jb, n->vendor);
        snprintf(head, sizeof(head), ",\"lastSeen\":%lld}", (long long)n->last_seen);
        jb_puts(&jb, head);
        emitted++;
    }
    jb_puts(&jb, "]}\n");

    (void)write_file_atomic(out_path, jb.data, jb.len);
    if (also_stdout) {
        fwrite(jb.data, 1, jb.len, stdout);
        fflush(stdout);
    }
    free(jb.data);
    g_dirty = false;
}

/* ---------------- Socket Setup ---------------- */

static void set_nonblock(int fd) {
    int fl = fcntl(fd, F_GETFL, 0);
    if (fl >= 0) (void)fcntl(fd, F_SETFL, fl | O_NONBLOCK);
}

static int open_l2_socket(uint16_t eth_proto, const uint8_t mcast_mac[6]) {
    int fd = socket(AF_PACKET, SOCK_RAW, htons(eth_proto));
    if (fd < 0) return -1;
    set_nonblock(fd);

    for (int i = 0; i < g_slave_cnt; i++) {
        if (g_slaves[i].ifindex <= 0 || g_slaves[i].is_wireless) continue;
        disc_packet_mreq_t mr;
        memset(&mr, 0, sizeof(mr));
        mr.mr_ifindex = g_slaves[i].ifindex;
        mr.mr_type = PACKET_MR_MULTICAST;
        mr.mr_alen = 6;
        memcpy(mr.mr_address, mcast_mac, 6);
        (void)setsockopt(fd, SOL_PACKET, PACKET_ADD_MEMBERSHIP, &mr, sizeof(mr));
    }
    return fd;
}

static int open_udp_listener(uint16_t port, bool join_mdns) {
    int fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (fd < 0) return -1;
    set_nonblock(fd);
    int one = 1;
    (void)setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
#ifdef SO_REUSEPORT
    (void)setsockopt(fd, SOL_SOCKET, SO_REUSEPORT, &one, sizeof(one));
#endif
    (void)setsockopt(fd, SOL_SOCKET, SO_BROADCAST, &one, sizeof(one));

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    addr.sin_addr.s_addr = INADDR_ANY;
    if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        /* If port already bound (e.g. avahi), keep unbound socket for active queries */
        if (!join_mdns) {
            close(fd);
            return -1;
        }
    }

    if (join_mdns) {
        struct ip_mreq mreq;
        memset(&mreq, 0, sizeof(mreq));
        inet_pton(AF_INET, "224.0.0.251", &mreq.imr_multiaddr);
        uint32_t lan_ip = get_lan_ipv4();
        mreq.imr_interface.s_addr = lan_ip ? lan_ip : INADDR_ANY;
        (void)setsockopt(fd, IPPROTO_IP, IP_ADD_MEMBERSHIP, &mreq, sizeof(mreq));
        if (lan_ip != 0) {
            struct in_addr out_if = { .s_addr = lan_ip };
            (void)setsockopt(fd, IPPROTO_IP, IP_MULTICAST_IF, &out_if, sizeof(out_if));
        }
    }
    return fd;
}

static void trigger_active_sweep(int mndp_fd, int mdns_fd, int nbns_fd) {
    load_local_macs();
    load_bridge_slaves();

    LanHost hosts[MAX_LAN_HOSTS];
    int hcnt = load_lan_hosts(hosts, MAX_LAN_HOSTS);

    /* 1. MNDP active discovery broadcast */
    if (mndp_fd >= 0) {
        uint8_t probe[4] = { 0, 0, 0, 0 };
        struct sockaddr_in bcast;
        memset(&bcast, 0, sizeof(bcast));
        bcast.sin_family = AF_INET;
        bcast.sin_port = htons(5678);
        bcast.sin_addr.s_addr = INADDR_BROADCAST;
        (void)sendto(mndp_fd, probe, sizeof(probe), 0, (struct sockaddr *)&bcast, sizeof(bcast));
    }

    /* 2. Targeted mDNS reverse PTR & NetBIOS NBSTAT queries */
    for (int i = 0; i < hcnt; i++) {
        if (mdns_fd >= 0) send_mdns_reverse_ptr(mdns_fd, hosts[i].ip);
        if (nbns_fd >= 0) send_nbstat_query(nbns_fd, hosts[i].ip_be, (uint16_t)(0x4200U + (uint16_t)i));
    }

    /* 3. HTTP <title> probe for still-unnamed hosts (500ms total non-blocking budget) */
    run_http_title_sweep(hosts, hcnt);

    /* 4. Correlate ARP/FDB/OUI */
    correlate_with_lan_hosts(hosts, hcnt);
}

int main(int argc, char **argv) {
    signal(SIGPIPE, SIG_IGN);
    signal(SIGINT, handle_sig);
    signal(SIGTERM, handle_sig);

    bool once_mode = false;
    int sweep_sec = DEFAULT_SWEEP_SEC;
    const char *out_path = DEFAULT_OUT_PATH;

    for (int i = 1; i < argc; i++) {
        if (strcmp(argv[i], "--once") == 0) {
            once_mode = true;
        } else if (strcmp(argv[i], "--sweep-sec") == 0 && i + 1 < argc) {
            int v = atoi(argv[++i]);
            if (v >= 10 && v <= 3600) sweep_sec = v;
        } else if (strcmp(argv[i], "--out") == 0 && i + 1 < argc) {
            out_path = argv[++i];
        }
    }

    load_local_macs();
    load_bridge_slaves();

    static const uint8_t lldp_mcast[6] = { 0x01, 0x80, 0xC2, 0x00, 0x00, 0x0E };
    static const uint8_t cdp_mcast[6]  = { 0x01, 0x00, 0x0C, 0xCC, 0xCC, 0xCC };

    int lldp_fd = open_l2_socket(ETH_P_LLDP, lldp_mcast);
    int cdp_fd  = open_l2_socket(ETH_P_802_2, cdp_mcast);
    int mndp_fd = open_udp_listener(5678, false);
    int mdns_fd = open_udp_listener(5353, true);
    int nbns_fd = socket(AF_INET, SOCK_DGRAM, 0);
    if (nbns_fd >= 0) set_nonblock(nbns_fd);

    /* Initial active sweep */
    trigger_active_sweep(mndp_fd, mdns_fd, nbns_fd);

    int64_t start_ms = now_ms();
    int64_t next_sweep_ms = start_ms + (int64_t)sweep_sec * 1000LL;
    int64_t once_end_ms = start_ms + 3000LL;
    int64_t last_flush_ms = 0;

    if (!once_mode) {
        flush_neighbors_json(out_path, false);
        last_flush_ms = now_ms();
    }

    uint8_t pkt[2048];
    while (!g_stop) {
        int64_t now = now_ms();
        if (once_mode && now >= once_end_ms) break;

        if (!once_mode && now >= next_sweep_ms) {
            trigger_active_sweep(mndp_fd, mdns_fd, nbns_fd);
            flush_neighbors_json(out_path, false);
            last_flush_ms = now_ms();
            next_sweep_ms = last_flush_ms + (int64_t)sweep_sec * 1000LL;
            continue;
        }

        struct pollfd pfds[5];
        int kinds[5];
        int nfds = 0;
        if (lldp_fd >= 0) { pfds[nfds] = (struct pollfd){ lldp_fd, POLLIN, 0 }; kinds[nfds++] = 1; }
        if (cdp_fd >= 0)  { pfds[nfds] = (struct pollfd){ cdp_fd,  POLLIN, 0 }; kinds[nfds++] = 2; }
        if (mndp_fd >= 0) { pfds[nfds] = (struct pollfd){ mndp_fd, POLLIN, 0 }; kinds[nfds++] = 3; }
        if (mdns_fd >= 0) { pfds[nfds] = (struct pollfd){ mdns_fd, POLLIN, 0 }; kinds[nfds++] = 4; }
        if (nbns_fd >= 0) { pfds[nfds] = (struct pollfd){ nbns_fd, POLLIN, 0 }; kinds[nfds++] = 5; }

        int64_t target_ms = once_mode ? once_end_ms : next_sweep_ms;
        int wait_ms = (int)(target_ms - now);
        if (wait_ms > 2000) wait_ms = 2000;
        if (wait_ms < 50) wait_ms = 50;

        int pr = poll(pfds, (nfds_t)nfds, wait_ms);
        if (pr < 0) {
            if (errno == EINTR) continue;
            break;
        }
        if (pr > 0) {
            for (int k = 0; k < nfds; k++) {
                if (!(pfds[k].revents & POLLIN)) continue;
                int kind = kinds[k];
                for (;;) {
                    if (kind == 1 || kind == 2) {
                        disc_sockaddr_ll_t sll;
                        socklen_t slen = sizeof(sll);
                        ssize_t r = recvfrom(pfds[k].fd, pkt, sizeof(pkt), MSG_DONTWAIT,
                                             (struct sockaddr *)&sll, &slen);
                        if (r <= 0) break;
                        const char *lif = slave_name_by_ifindex(sll.sll_ifindex);
                        if (kind == 1) handle_lldp_packet(pkt, (size_t)r, lif);
                        else           handle_cdp_packet(pkt, (size_t)r, lif);
                    } else {
                        struct sockaddr_in from;
                        socklen_t flen = sizeof(from);
                        ssize_t r = recvfrom(pfds[k].fd, pkt, sizeof(pkt), MSG_DONTWAIT,
                                             (struct sockaddr *)&from, &flen);
                        if (r <= 0) break;
                        char sip[24];
                        inet_ntop(AF_INET, &from.sin_addr, sip, sizeof(sip));
                        if (kind == 3)      handle_mndp_packet(pkt, (size_t)r, sip);
                        else if (kind == 4) handle_mdns_packet(pkt, (size_t)r, sip);
                        else if (kind == 5) handle_nbstat_reply(pkt, (size_t)r, sip);
                    }
                }
            }
        }

        /* Debounced atomic flush in daemon mode when new passive packets arrive */
        if (!once_mode && g_dirty && (now_ms() - last_flush_ms) >= 2000LL) {
            LanHost hosts[MAX_LAN_HOSTS];
            int hcnt = load_lan_hosts(hosts, MAX_LAN_HOSTS);
            correlate_with_lan_hosts(hosts, hcnt);
            flush_neighbors_json(out_path, false);
            last_flush_ms = now_ms();
        }
    }

    if (once_mode) {
        LanHost hosts[MAX_LAN_HOSTS];
        int hcnt = load_lan_hosts(hosts, MAX_LAN_HOSTS);
        correlate_with_lan_hosts(hosts, hcnt);
        flush_neighbors_json(out_path, true);
    }

    if (lldp_fd >= 0) close(lldp_fd);
    if (cdp_fd >= 0)  close(cdp_fd);
    if (mndp_fd >= 0) close(mndp_fd);
    if (mdns_fd >= 0) close(mdns_fd);
    if (nbns_fd >= 0) close(nbns_fd);
    return 0;
}
