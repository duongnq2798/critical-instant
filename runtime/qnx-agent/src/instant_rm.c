/*
 * instant-rm — a QNX 8.0 resource manager that keeps live deadline statistics at /dev/instant.
 *
 * Instrumented programs write one line per finished span (see include/instant_live.h):
 *   S <span> <budget_us> <duration_ns>
 * and anyone can read the current state with ordinary POSIX tools:
 *   cat /dev/instant
 *
 * It needs no trace session, so it can run all the time on a target, while tracelogger is
 * used to explain a miss in detail. Statistics per span: count, budget misses, last, p99
 * over the last WINDOW samples, max, and the pid that last reported it.
 *
 * Usage (as root: attaching a pathname needs the PROCMGR_AID_PATHSPACE ability):
 *   instant-rm [-p path] &
 *
 * APIs used (QNX SDP 8.0): dispatch_create, resmgr_attach, iofunc_func_init,
 * iofunc_attr_init, iofunc_read_verify, iofunc_write_verify, resmgr_msgread,
 * dispatch_block, dispatch_handler.
 */
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <sys/iofunc.h> /* before dispatch.h, so RESMGR_OCB_T is iofunc_ocb_t */
#include <sys/dispatch.h>
#include <sys/neutrino.h>

#define MAX_SPANS 32
#define NAME_LEN 48
#define WINDOW 1024

typedef struct {
    char name[NAME_LEN];
    unsigned budget_us;
    uint64_t count, misses, last_ns, max_ns;
    pid_t pid;
    uint32_t ring_n, ring_i;
    uint64_t ring[WINDOW];
} span_t;

static span_t g_spans[MAX_SPANS];
static int g_nspans;
static uint64_t g_rejected;
static uint64_t g_start_ns;
static const char *g_path = "/dev/instant";
static char g_snap[8192];
static size_t g_snap_len;
static uint64_t g_sorted[WINDOW];
static iofunc_attr_t g_attr;

static uint64_t now_ns(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000000ull + (uint64_t)ts.tv_nsec;
}

static span_t *find_span(const char *name) {
    for (int i = 0; i < g_nspans; i++)
        if (strcmp(g_spans[i].name, name) == 0) return &g_spans[i];
    if (g_nspans == MAX_SPANS) return NULL;
    span_t *s = &g_spans[g_nspans++];
    memset(s, 0, sizeof *s);
    snprintf(s->name, sizeof s->name, "%s", name);
    return s;
}

static void record(const char *name, unsigned budget_us, uint64_t ns, pid_t pid) {
    span_t *s = find_span(name);
    if (!s) {
        g_rejected++;
        return;
    }
    s->budget_us = budget_us;
    s->count++;
    if (budget_us && ns > (uint64_t)budget_us * 1000ull) s->misses++;
    s->last_ns = ns;
    if (ns > s->max_ns) s->max_ns = ns;
    s->pid = pid;
    s->ring[s->ring_i] = ns;
    s->ring_i = (s->ring_i + 1) % WINDOW;
    if (s->ring_n < WINDOW) s->ring_n++;
}

static void handle_line(const char *line, pid_t pid) {
    char name[NAME_LEN];
    unsigned budget;
    unsigned long long ns;
    if (line[0] == '\0' || line[0] == '\r') return;
    if (line[0] == 'R' && (line[1] == '\0' || line[1] == '\r')) {
        g_nspans = 0;
        g_rejected = 0;
        g_start_ns = now_ns();
        return;
    }
    if (sscanf(line, "S %47s %u %llu", name, &budget, &ns) == 3) record(name, budget, (uint64_t)ns, pid);
    else g_rejected++;
}

static int cmp_u64(const void *a, const void *b) {
    uint64_t x = *(const uint64_t *)a, y = *(const uint64_t *)b;
    return x < y ? -1 : x > y;
}

#define APPEND(...)                                                                         \
    do {                                                                                    \
        int n_ = snprintf(g_snap + g_snap_len, sizeof g_snap - g_snap_len, __VA_ARGS__);   \
        if (n_ > 0) g_snap_len += (size_t)n_ < sizeof g_snap - g_snap_len ? (size_t)n_ : sizeof g_snap - g_snap_len - 1; \
    } while (0)

/*
 * The text served by read(). It fits an 80-column QNX console. Whitespace-separated columns;
 * lines starting with '#' are comments. Times are in microseconds.
 */
static void render(void) {
    g_snap_len = 0;
    APPEND("# %s: instant-rm pid %d, up %.1f s; all times in us\n", g_path, getpid(), (double)(now_ns() - g_start_ns) / 1e9);
    APPEND("# p99 over the last %d samples of each span\n", WINDOW);
    APPEND("# %-12s %6s %7s %6s %6s %8s %8s %9s %7s\n", "span", "budget", "count", "misses", "miss%", "last", "p99", "max", "pid");
    for (int i = 0; i < g_nspans; i++) {
        span_t *s = &g_spans[i];
        uint64_t p99 = 0;
        if (s->ring_n) {
            memcpy(g_sorted, s->ring, s->ring_n * sizeof g_sorted[0]);
            qsort(g_sorted, s->ring_n, sizeof g_sorted[0], cmp_u64);
            uint32_t k = (s->ring_n * 99 + 99) / 100; /* ceil(0.99 n) */
            p99 = g_sorted[k - 1];
        }
        APPEND(" %-13s %6u %7llu %6llu %6.2f %8.1f %8.1f %9.1f %7d\n", s->name, s->budget_us,
               (unsigned long long)s->count, (unsigned long long)s->misses,
               s->count ? 100.0 * (double)s->misses / (double)s->count : 0.0,
               (double)s->last_ns / 1e3, (double)p99 / 1e3, (double)s->max_ns / 1e3, (int)s->pid);
    }
    APPEND("# rejected_lines %llu\n", (unsigned long long)g_rejected);
}

static int io_read(resmgr_context_t *ctp, io_read_t *msg, RESMGR_OCB_T *ocb) {
    int status = iofunc_read_verify(ctp, msg, ocb, NULL);
    if (status != EOK) return status;
    if ((msg->i.xtype & _IO_XTYPE_MASK) != _IO_XTYPE_NONE) return ENOSYS;
    /* A fresh snapshot for each read from the start; the server is single-threaded. */
    if (ocb->offset == 0) render();
    size_t left = ocb->offset < (off_t)g_snap_len ? g_snap_len - (size_t)ocb->offset : 0;
    size_t want = _IO_READ_GET_NBYTES(msg);
    size_t nbytes = left < want ? left : want;
    _IO_SET_READ_NBYTES(ctp, nbytes);
    if (nbytes == 0) return _RESMGR_NPARTS(0);
    SETIOV(ctp->iov, g_snap + ocb->offset, nbytes);
    ocb->offset += (off_t)nbytes;
    ocb->attr->flags |= IOFUNC_ATTR_ATIME;
    return _RESMGR_NPARTS(1);
}

static int io_write(resmgr_context_t *ctp, io_write_t *msg, RESMGR_OCB_T *ocb) {
    int status = iofunc_write_verify(ctp, msg, ocb, NULL);
    if (status != EOK) return status;
    if ((msg->i.xtype & _IO_XTYPE_MASK) != _IO_XTYPE_NONE) return ENOSYS;
    size_t nbytes = _IO_WRITE_GET_NBYTES(msg);
    char buf[1024];
    size_t n = nbytes < sizeof buf - 1 ? nbytes : sizeof buf - 1;
    if (n && resmgr_msgread(ctp, buf, n, sizeof(msg->i)) == -1) return errno;
    buf[n] = '\0';
    if (nbytes > n) g_rejected++; /* longer than one buffer: the tail is dropped */
    char *save = NULL;
    for (char *line = strtok_r(buf, "\n", &save); line; line = strtok_r(NULL, "\n", &save)) handle_line(line, ctp->info.pid);
    _IO_SET_WRITE_NBYTES(ctp, nbytes);
    if (nbytes) ocb->attr->flags |= IOFUNC_ATTR_MTIME | IOFUNC_ATTR_CTIME;
    return _RESMGR_NPARTS(0);
}

int main(int argc, char **argv) {
    int c;
    while ((c = getopt(argc, argv, "p:h")) != -1) {
        switch (c) {
        case 'p': g_path = optarg; break;
        default:
            fprintf(stderr, "usage: %s [-p path]   (default /dev/instant; run as root)\n", argv[0]);
            return c == 'h' ? 0 : 1;
        }
    }
    g_start_ns = now_ns();

    dispatch_t *dpp = dispatch_create();
    if (!dpp) {
        perror("dispatch_create");
        return 1;
    }
    resmgr_attr_t rattr;
    memset(&rattr, 0, sizeof rattr);
    rattr.nparts_max = 1;
    rattr.msg_max_size = 2048;

    static resmgr_connect_funcs_t connect_funcs;
    static resmgr_io_funcs_t io_funcs;
    iofunc_func_init(_RESMGR_CONNECT_NFUNCS, &connect_funcs, _RESMGR_IO_NFUNCS, &io_funcs);
    io_funcs.read = io_read;
    io_funcs.write = io_write;
    iofunc_attr_init(&g_attr, S_IFCHR | 0666, NULL, NULL);

    if (resmgr_attach(dpp, &rattr, g_path, _FTYPE_ANY, 0, &connect_funcs, &io_funcs, &g_attr) == -1) {
        perror("resmgr_attach");
        return 1;
    }
    dispatch_context_t *ctp = dispatch_context_alloc(dpp);
    if (!ctp) {
        perror("dispatch_context_alloc");
        return 1;
    }
    fprintf(stderr, "instant-rm: serving %s (pid %d)\n", g_path, getpid());
    for (;;) {
        if ((ctp = dispatch_block(ctp)) == NULL) {
            perror("dispatch_block");
            return 1;
        }
        dispatch_handler(ctp);
    }
}
