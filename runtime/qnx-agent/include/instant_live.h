/*
 * instant_live.h — report span durations to the instant-rm resource manager (/dev/instant).
 *
 * Optional companion to instant_probe.h. instant_probe.h writes markers into the kernel
 * trace, which needs a tracelogger session; this header reports each finished span to a
 * running instant-rm, which keeps live budget statistics that `cat /dev/instant` prints.
 *
 * Each sample is one write(). On QNX that is one message to the resource manager, which
 * receives it at the sender's priority (QNX priority inheritance on message passing).
 *
 * Line protocol (one or more lines per write):
 *   S <span> <budget_us> <duration_ns>     one finished span instance
 *   R                                      reset all statistics
 *
 * Usage:
 *   int fd = instant_live_open();          // -1 if instant-rm is not running; samples are then dropped
 *   instant_live_sample(fd, "control_cycle", 400, duration_ns);
 */
#ifndef INSTANT_LIVE_H
#define INSTANT_LIVE_H

#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <unistd.h>

#ifndef INSTANT_LIVE_PATH
#define INSTANT_LIVE_PATH "/dev/instant"
#endif

static inline int instant_live_open(void) { return open(INSTANT_LIVE_PATH, O_WRONLY); }

static inline void instant_live_sample(int fd, const char *span, unsigned budget_us, uint64_t duration_ns) {
    if (fd < 0) return;
    char buf[128];
    int n = snprintf(buf, sizeof buf, "S %s %u %llu\n", span, budget_us, (unsigned long long)duration_ns);
    if (n > 0 && n < (int)sizeof buf) (void)write(fd, buf, (size_t)n);
}

#endif /* INSTANT_LIVE_H */
