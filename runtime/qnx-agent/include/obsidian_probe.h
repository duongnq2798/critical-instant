/*
 * obsidian_probe.h — zero-dependency timing probes for QNX 8.0.
 *
 * Emits OBSIDIAN span markers into the QNX kernel trace stream as user string
 * events, using TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, ...). Inserting user
 * events does not require the PROCMGR_AID_TRACE ability (QNX SDP 8.0
 * TraceEvent() docs); the markers are only recorded while a trace session
 * (e.g. tracelogger) is running, and cost a single kernel call otherwise.
 *
 * Marker protocol (parsed by @obsidian/trace-engine):
 *   OBS|B|<span>              begin span on the calling thread
 *   OBS|E|<span>              end span on the calling thread
 *   OBS|BUDGET|<span>|<us>    declare the span's timing budget in microseconds
 *
 * Usage:
 *   OBS_BUDGET("control_cycle", 400);
 *   for (;;) { wait_period(); OBS_BEGIN("control_cycle"); work(); OBS_END("control_cycle"); }
 *
 * Define OBSIDIAN_PROBES_DISABLED to compile every probe to nothing.
 */
#ifndef OBSIDIAN_PROBE_H
#define OBSIDIAN_PROBE_H

#include <stdio.h>

#if defined(__QNX__) && !defined(OBSIDIAN_PROBES_DISABLED)
#include <sys/neutrino.h>
#include <sys/trace.h>

/* Event id inside the user range [_NTO_TRACE_USERFIRST, _NTO_TRACE_USERLAST]. */
#ifndef OBSIDIAN_EVENT_ID
#define OBSIDIAN_EVENT_ID (_NTO_TRACE_USERFIRST + 900)
#endif

static inline void obs_emit(const char *kind, const char *span) {
    char buf[96];
    snprintf(buf, sizeof buf, "OBS|%s|%s", kind, span);
    (void)TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, OBSIDIAN_EVENT_ID, buf);
}

static inline void obs_budget(const char *span, unsigned budget_us) {
    char buf[96];
    snprintf(buf, sizeof buf, "OBS|BUDGET|%s|%u", span, budget_us);
    (void)TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, OBSIDIAN_EVENT_ID, buf);
}

#define OBS_BEGIN(span) obs_emit("B", (span))
#define OBS_END(span) obs_emit("E", (span))
#define OBS_BUDGET(span, us) obs_budget((span), (us))

#else /* not QNX, or probes disabled */

#define OBS_BEGIN(span) ((void)0)
#define OBS_END(span) ((void)0)
#define OBS_BUDGET(span, us) ((void)0)

#endif
#endif /* OBSIDIAN_PROBE_H */
