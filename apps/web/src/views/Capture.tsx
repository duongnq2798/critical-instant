import { Glyph } from '../lib.tsx';

const REPO = 'https://github.com/duongnq2798/critical-instant/blob/main';
// Copied from docs/evidence/QNX_CAPTURE.md (recorded 2026-11-30 and 2026-12-03); keep the two in sync.
const RUNS = [
  { id: 'qnx-baseline', name: 'baseline', cmd: './instant-capture.sh baseline 4 ./instant-demo -d 3', out: 'cycles=2948 overruns(>400us)=207 worst=79666 us', sha: '5373bbf158437fb7e7d5858f02ac8cdd9217e4ea4783dfe670ccae2212fe9e74' },
  { id: 'qnx-regression', name: 'regression', cmd: './instant-capture.sh regression 4 ./instant-demo -d 3 -L 55 -n 2 -b 700 -w 90', out: 'cycles=3100 overruns(>400us)=457 worst=106145 us', sha: 'fe884f9f5de77f391580fe1a364cb216f8a0be912baa4406e001639f35a1a3ce' },
  { id: 'qnx-fix', name: 'fix', cmd: './instant-capture.sh fixed 4 ./instant-demo -d 3 -L 45 -n 2 -b 700 -w 35', out: 'cycles=3005 overruns(>400us)=325 worst=305548 us', sha: '177ed8ea28fc6a1ea2da61a934e7b37e21a0b3bf86f2f28aaa0bc792bd10a29b' },
  { id: 'qnx-baseline-rerun', name: 'baseline re-run', cmd: './instant-capture.sh baseline2 4 ./instant-demo -d 3', out: 'cycles=3001 overruns(>400us)=268 worst=152587 us', sha: 'b01673746ee621c2a38d5d0f09b936c64726ac7d19aa57ee19e547e025a710f8' },
];

export function Capture() {
  return (
    <div className="page fade-in" style={{ maxWidth: 980 }}>
      <div className="page-head">
        <div>
          <h1>Capture a real trace on QNX 8.0</h1>
          <p className="lead">
            Critical Instant analyzes standard QNX kernel traces. The on-target pieces are plain QNX tools plus one header file. There is no agent daemon, and the probes need no special privileges.
          </p>
        </div>
      </div>

      <section className="ranreal" aria-labelledby="rr-h">
        <h2 id="rr-h">This ran on QNX 8.0</h2>
        <p className="ink2">
          The QNX traces in the library were recorded with these steps (baseline and regression on 2026-11-30, the fix and a baseline re-run on 2026-12-03), on a QNX 8.0 x86_64 image built with <span className="ledger">mkqnximage</span> and run in VirtualBox 7.2 (2 CPUs, 1 GB).
          The VM ran on a Windows hypervisor, so absolute timings include hypervisor pauses; Critical Instant marks those as unobserved.
        </p>
        <div className="code" aria-label="Output of uname on the target">{`$ uname -a
QNX instant-qnx 8.0.0 2026/10/30-09:10:05EDT x86pc x86_64`}</div>
        <ul className="runs">
          {RUNS.map((r) => (
            <li key={r.id}>
              <div className="runs-head">
                <strong>{r.name}</strong>
                <a href={`#/t/${r.id}/overview`}>Open this trace</a>
              </div>
              <div className="ledger ink2 runs-line">{r.cmd}</div>
              <div className="ledger muted runs-line">{r.out}</div>
              <div className="ledger muted runs-line runs-sha"><span className="ink2">sha256</span> {r.sha}</div>
            </li>
          ))}
        </ul>
        <p className="ink2" style={{ fontSize: 13, margin: '12px 0 0' }}>
          The fix puts the load threads below control (priority 45) and restores the sensor's work to 35 µs. In the fully observed misses of the fix run, sensor is again the only application thread at or above control's priority, and control waited for a CPU 29.8 ms in total instead of 81.9 ms.
          The regression gate still fails, and so does the unchanged baseline re-run against the first baseline: on this VM, run-to-run noise is larger than the gate's 20 % tolerance. We left the threshold as it is. A clean before-and-after needs real hardware or many runs.{' '}
          <a href="#/t/qnx-fix/instant?base=qnx-baseline">Open the fix's critical instant</a> · <a href="#/compare?base=qnx-regression&candidate=qnx-fix">Compare regression and fix</a>
        </p>
        <p className="muted" style={{ fontSize: 13, margin: '10px 0 0' }}>
          Full record: <a href={`${REPO}/docs/evidence/QNX_CAPTURE.md`} target="_blank" rel="noreferrer noopener">capture evidence <Glyph name="out" size={10} /></a> and{' '}
          <a href={`${REPO}/docs/evidence/QNX_BUILD.md`} target="_blank" rel="noreferrer noopener">build evidence <Glyph name="out" size={10} /></a>.
        </p>
      </section>

      <h2 style={{ margin: '28px 0 14px' }}>Do it yourself</h2>
      <ol className="steps">
        <li>
          <h3>Get QNX SDP 8.0 and a target</h3>
          <p className="ink2">
            Free non-commercial access through <a href="https://qnx.software/en/developers/get-started/qnx-everywhere" target="_blank" rel="noreferrer noopener">QNX Everywhere <Glyph name="out" size={10} /></a>. We used an x86_64 image from <span className="ledger">mkqnximage --type=vbox</span>. The demo also builds for Raspberry Pi 4/5 (aarch64le), but has not been run on one yet.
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
          <div className="code">{`# write traces to RAM (/dev/shmem) so disk I/O stays out of the capture
export INSTANT_OUT=/dev/shmem
# baseline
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
            <li>Everything else (parsing, analysis, the timeline, regression gating, CLI, API and MCP) runs on Windows, macOS or Linux.</li>
          </ul>
          <p style={{ marginBottom: 0 }}>The library ships six traces: the four QNX 8.0 captures above, and two <strong>simulated</strong> traces from Critical Instant's own scheduler model, labelled Synthetic on every screen.</p>
        </div>
      </section>
    </div>
  );
}
