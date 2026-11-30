/*
 * instant-demo — a small real-time workload for QNX 8.0 that exercises the
 * behaviours Critical Instant analyses, so a real kernel trace can be captured on QEMU
 * or a Raspberry Pi and compared against a known-good baseline.
 *
 *   control  : periodic loop (default 1 kHz, prio 50) with a 400 us budget,
 *              queries the sensor server with MsgSend() every cycle
 *   sensor   : server thread blocked in MsgReceive(), replies with MsgReply()
 *   load     : optional CPU hog(s) at a chosen priority (the "regression")
 *
 * Usage:
 *   instant-demo [-p period_us] [-d seconds] [-w sensor_work_us]
 *                 [-L load_prio] [-n load_threads] [-b load_burst_us] [-i load_interval_us] [-r]
 *
 *   -r  also report every control_cycle to the instant-rm resource manager (/dev/instant)
 *
 *   Baseline:    instant-demo -d 5
 *   Regression:  instant-demo -d 5 -L 55 -n 2 -b 700 -i 15000 -w 90
 *
 * APIs used (QNX SDP 8.0): ChannelCreate, ConnectAttach, MsgSend, MsgReceive,
 * MsgReply, clock_nanosleep(TIMER_ABSTIME), pthread_attr_setschedparam,
 * TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT) via instant_probe.h.
 */
#include <errno.h>
#include <pthread.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <sys/neutrino.h>

#include "instant_live.h"
#include "instant_probe.h"

typedef struct {
    uint16_t type;
    uint16_t seq;
} sensor_req_t;

typedef struct {
    int32_t value;
    uint32_t seq;
} sensor_rep_t;

static int g_chid = -1;
static unsigned g_period_us = 1000;
static unsigned g_sensor_work_us = 35;
static unsigned g_duration_s = 5;
static unsigned g_load_burst_us = 700;
static unsigned g_load_interval_us = 15000;
static atomic_int g_stop;
static int g_live;

static uint64_t now_ns(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000000ull + (uint64_t)ts.tv_nsec;
}

/* Busy work for a wall-clock duration (keeps the thread RUNNING in the trace). */
static void spin_us(unsigned us) {
    uint64_t end = now_ns() + (uint64_t)us * 1000ull;
    volatile uint32_t x = 0;
    while (now_ns() < end) x += 1;
}

static void add_ns(struct timespec *ts, uint64_t ns) {
    ts->tv_nsec += (long)(ns % 1000000000ull);
    ts->tv_sec += (time_t)(ns / 1000000000ull);
    if (ts->tv_nsec >= 1000000000L) {
        ts->tv_nsec -= 1000000000L;
        ts->tv_sec += 1;
    }
}

static void *sensor_server(void *arg) {
    (void)arg;
    sensor_req_t req;
    sensor_rep_t rep;
    for (;;) {
        int rcvid = MsgReceive(g_chid, &req, sizeof req, NULL);
        if (rcvid == -1) {
            if (errno == EINTR) continue;
            perror("MsgReceive");
            break;
        }
        if (rcvid == 0) continue; /* pulse */
        spin_us(g_sensor_work_us);
        rep.value = (int32_t)(req.seq * 3);
        rep.seq = req.seq;
        MsgReply(rcvid, EOK, &rep, sizeof rep);
    }
    return NULL;
}

static void *control_loop(void *arg) {
    (void)arg;
    int coid = ConnectAttach(0, 0, g_chid, _NTO_SIDE_CHANNEL, 0);
    if (coid == -1) {
        perror("ConnectAttach");
        return NULL;
    }
    INSTANT_BUDGET("control_cycle", 400);
    int live = g_live ? instant_live_open() : -1;
    if (g_live && live == -1) perror("open " INSTANT_LIVE_PATH " (is instant-rm running?)");
    struct timespec next;
    clock_gettime(CLOCK_MONOTONIC, &next);
    uint64_t cycles = 0, overruns = 0, worst_ns = 0;
    const uint64_t budget_ns = 400000;
    sensor_req_t req = {1, 0};
    sensor_rep_t rep;
    while (!atomic_load(&g_stop)) {
        add_ns(&next, (uint64_t)g_period_us * 1000ull);
        clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &next, NULL);
        uint64_t t0 = now_ns();
        INSTANT_BEGIN("control_cycle");
        spin_us(120);
        req.seq++;
        if (MsgSend(coid, &req, sizeof req, &rep, sizeof rep) == -1) perror("MsgSend");
        spin_us(80);
        INSTANT_END("control_cycle");
        uint64_t d = now_ns() - t0;
        instant_live_sample(live, "control_cycle", 400, d);
        if (d > worst_ns) worst_ns = d;
        if (d > budget_ns) overruns++;
        cycles++;
    }
    printf("control: cycles=%llu overruns(>400us)=%llu worst=%llu us\n", (unsigned long long)cycles, (unsigned long long)overruns, (unsigned long long)(worst_ns / 1000));
    ConnectDetach(coid);
    if (live != -1) close(live);
    return NULL;
}

static void *load_thread(void *arg) {
    unsigned idx = (unsigned)(uintptr_t)arg;
    struct timespec next;
    clock_gettime(CLOCK_MONOTONIC, &next);
    add_ns(&next, 7000000ull + idx * 3000ull);
    while (!atomic_load(&g_stop)) {
        clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &next, NULL);
        INSTANT_BEGIN("load_burst");
        spin_us(g_load_burst_us);
        INSTANT_END("load_burst");
        add_ns(&next, (uint64_t)g_load_interval_us * 1000ull);
    }
    return NULL;
}

static int spawn(pthread_t *t, int prio, void *(*fn)(void *), void *arg, const char *name) {
    pthread_attr_t attr;
    struct sched_param sp;
    pthread_attr_init(&attr);
    pthread_attr_setinheritsched(&attr, PTHREAD_EXPLICIT_SCHED);
    pthread_attr_setschedpolicy(&attr, SCHED_FIFO);
    memset(&sp, 0, sizeof sp);
    sp.sched_priority = prio;
    pthread_attr_setschedparam(&attr, &sp);
    int rc = pthread_create(t, &attr, fn, arg);
    pthread_attr_destroy(&attr);
    if (rc != EOK) {
        fprintf(stderr, "pthread_create(%s, prio %d): %s\n", name, prio, strerror(rc));
        return -1;
    }
    pthread_setname_np(*t, name);
    return 0;
}

int main(int argc, char **argv) {
    int load_prio = 0, load_threads = 0, c;
    while ((c = getopt(argc, argv, "p:d:w:L:n:b:i:rh")) != -1) {
        switch (c) {
        case 'p': g_period_us = (unsigned)strtoul(optarg, NULL, 10); break;
        case 'd': g_duration_s = (unsigned)strtoul(optarg, NULL, 10); break;
        case 'w': g_sensor_work_us = (unsigned)strtoul(optarg, NULL, 10); break;
        case 'L': load_prio = atoi(optarg); break;
        case 'n': load_threads = atoi(optarg); break;
        case 'b': g_load_burst_us = (unsigned)strtoul(optarg, NULL, 10); break;
        case 'i': g_load_interval_us = (unsigned)strtoul(optarg, NULL, 10); break;
        case 'r': g_live = 1; break;
        default:
            fprintf(stderr, "usage: %s [-p period_us] [-d s] [-w sensor_us] [-L load_prio -n threads -b burst_us -i interval_us] [-r]\n", argv[0]);
            return c == 'h' ? 0 : 1;
        }
    }
    if (load_prio > 0 && load_threads == 0) load_threads = 1;

    g_chid = ChannelCreate(0);
    if (g_chid == -1) {
        perror("ChannelCreate");
        return 1;
    }
    pthread_t srv, ctl, load[8];
    if (spawn(&srv, 49, sensor_server, NULL, "sensor") != 0) return 1;
    if (spawn(&ctl, 50, control_loop, NULL, "control") != 0) return 1;
    if (load_threads > 8) load_threads = 8;
    for (int i = 0; i < load_threads; i++) {
        char name[16];
        snprintf(name, sizeof name, "load%d", i + 1);
        if (spawn(&load[i], load_prio, load_thread, (void *)(uintptr_t)i, name) != 0) return 1;
    }
    printf("instant-demo: period=%uus sensor_work=%uus load=%d x prio %d (burst %uus / %uus) for %us\n", g_period_us, g_sensor_work_us, load_threads, load_prio, g_load_burst_us, g_load_interval_us, g_duration_s);

    sleep(g_duration_s);
    atomic_store(&g_stop, 1);
    pthread_join(ctl, NULL);
    for (int i = 0; i < load_threads; i++) pthread_join(load[i], NULL);
    /* sensor thread stays blocked in MsgReceive; process exit reclaims it */
    return 0;
}
