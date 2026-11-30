/*
 * instant_probe.h — zero-dependency timing probes for QNX 8.0.
 *
 * Emits Critical Instant span markers into the QNX kernel trace stream as user string
 * events, using TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, ...). Inserting user
 * events does not require the PROCMGR_AID_TRACE ability (QNX SDP 8.0
 * TraceEvent() docs); the markers are only recorded while a trace session
 * (e.g. tracelogger) is running, and cost a single kernel call otherwise.
 *
 * Marker protocol (parsed by @critical-instant/trace-engine):
 *   INST|B|<span>              begin span on the calling thread
 *   INST|E|<span>              end span on the calling thread
 *   INST|BUDGET|<span>|<us>    declare the span's timing budget in microseconds
 *
 * Usage:
 *   INSTANT_BUDGET("control_cycle", 400);
 *   for (;;) { wait_period(); INSTANT_BEGIN("control_cycle"); work(); INSTANT_END("control_cycle"); }
 *
 * Define INSTANT_PROBES_DISABLED to compile every probe to nothing.
 */
#ifndef INSTANT_PROBE_H
#define INSTANT_PROBE_H

#include <stdio.h>

#if defined(__QNX__) && !defined(INSTANT_PROBES_DISABLED)
#include <sys/neutrino.h>
#include <sys/trace.h>

/* Event id inside the user range [_NTO_TRACE_USERFIRST, _NTO_TRACE_USERLAST]. */
#ifndef INSTANT_EVENT_ID
#define INSTANT_EVENT_ID (_NTO_TRACE_USERFIRST + 900)
#endif

static inline void instant_emit(const char *kind, const char *span) {
    char buf[96];
    snprintf(buf, sizeof buf, "INST|%s|%s", kind, span);
    (void)TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, INSTANT_EVENT_ID, buf);
}

static inline void instant_budget(const char *span, unsigned budget_us) {
    char buf[96];
    snprintf(buf, sizeof buf, "INST|BUDGET|%s|%u", span, budget_us);
    (void)TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, INSTANT_EVENT_ID, buf);
}

#define INSTANT_BEGIN(span) instant_emit("B", (span))
#define INSTANT_END(span) instant_emit("E", (span))
#define INSTANT_BUDGET(span, us) instant_budget((span), (us))

#else /* not QNX, or probes disabled */

#define INSTANT_BEGIN(span) ((void)0)
#define INSTANT_END(span) ((void)0)
#define INSTANT_BUDGET(span, us) ((void)0)

#endif
#endif /* INSTANT_PROBE_H */
