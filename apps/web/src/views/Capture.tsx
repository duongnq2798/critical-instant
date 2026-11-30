export function Capture() {
  return (
    <div className="page fade-in" style={{ maxWidth: 980 }}>
      <div className="page-head">
        <div>
          <h1>Capture a real trace on QNX 8.0</h1>
          <p className="lead">
            Critical Instant analyzes standard QNX kernel traces. The on-target pieces are plain QNX tools plus one header file — no agent daemon, no special privileges for the probes.
          </p>
        </div>
      </div>
      <ol className="steps">
        <li>
          <h3>Get QNX SDP 8.0 and a target</h3>
          <p className="ink2">
            Free non-commercial access through <a href="https://qnx.software/en/developers/get-started/qnx-everywhere" target="_blank" rel="noreferrer noopener">QNX Everywhere ↗</a>. A QEMU x86_64 image or a Raspberry Pi 4/5 both work.
          </p>
        </li>
        <li>
          <h3>Build the demo workload (optional)</h3>
          <p className="ink2">A 1 kHz control loop that queries a server with MsgSend, instrumented with probes.</p>
          <div className="code">{`source ~/qnx800/qnxsdp-env.sh
cd runtime/qnx-agent
make ARCH=x86_64        # or ARCH=aarch64le for Raspberry Pi
# copy build/x86_64/instant-demo and scripts/instant-capture.sh to the target`}</div>
        </li>
        <li>
          <h3>Instrument your own code</h3>
          <div className="code">{`#include "instant_probe.h"   /* TraceEvent(_NTO_TRACE_INSERTUSRSTREVENT, ...) */

INSTANT_BUDGET("control_cycle", 400);      /* microseconds */
for (;;) {
    wait_for_period();
    INSTANT_BEGIN("control_cycle");
    do_control();
    INSTANT_END("control_cycle");
}`}</div>
        </li>
        <li>
          <h3>Capture on the target (as root)</h3>
          <div className="code">{`# baseline
./instant-capture.sh baseline 4 ./instant-demo -d 3
# regression: two prio-55 load threads, slower server
./instant-capture.sh regression 4 ./instant-demo -d 3 -L 55 -n 2 -b 700 -w 90

# or by hand:
tracelogger -s 4 -w -f /tmp/run.kev
traceprinter -f /tmp/run.kev -o /tmp/run.txt`}</div>
        </li>
        <li>
          <h3>Analyze on the host</h3>
          <div className="code">{`instant analyze regression.txt
instant compare baseline.txt regression.txt   # exit 1 on regression
instant serve                                  # this workspace`}</div>
          <p className="ink2">Or drop the .txt file into the <a href="#/traces">trace library</a>.</p>
        </li>
      </ol>
      <section className="card" style={{ marginTop: 8 }}>
        <div className="card-head"><h2>What needs a real QNX system</h2></div>
        <div className="card-body ink2" style={{ fontSize: 13 }}>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            <li>Capturing traces (tracelogger needs root and an instrumented procnto, which QNX 8.0 ships by default).</li>
            <li>Building <span className="ledger">instant-demo</span> (qcc from SDP 8.0).</li>
            <li>Everything else — parsing, analysis, the timeline, regression gating, CLI, API and MCP — runs on Windows, macOS or Linux.</li>
          </ul>
          <p style={{ marginBottom: 0 }}>The two demo traces bundled with Critical Instant are <strong>simulated</strong> and labelled as such on every screen.</p>
        </div>
      </section>
    </div>
  );
}
