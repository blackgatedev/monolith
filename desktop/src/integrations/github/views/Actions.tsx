// Actions: workflow runs (filter by workflow), run detail with jobs, steps and logs, re-run / cancel.
import { memo, useEffect, useMemo, useState } from 'react';
import { PlayCircle, RotateCcw, Square, ChevronRight, ChevronDown, GitBranch, ExternalLink, Workflow as WorkflowIcon, Copy, Search } from 'lucide-react';
import { bridge } from '@/lib/bridge';
import { toast } from '@/ui/Toast';
import { api, type Job, type WorkflowRun } from '../api';
import { useGh } from '../client';
import { ghPath } from '../route';
import { goGh } from '../nav';
import { CheckIcon, Empty, ErrorState, GhAvatar, RelTime, SkeletonRows, Spinner, runState } from '../ui';
import { duration, groupLines, parseLogLines, splitBySteps, type LogLine } from '../logs';
import { attempt, useRepoInfo } from './shared';

export default function Actions({ r }: { r: { owner: string; repo: string; workflow?: string } }) {
  const { owner, repo } = r;
  const wfs = useGh(`workflows:${owner}/${repo}`.toLowerCase(), () => api.workflows(owner, repo), { staleMs: 300_000 });
  const runs = useGh(`runs:${owner}/${repo}/${r.workflow ?? ''}`.toLowerCase(), () => api.runs(owner, repo, r.workflow), { staleMs: 15_000, pollMs: 30_000 });
  const list = runs.data?.workflow_runs ?? [];
  return (
    <div className="ghx-scroll">
      <div className="ghx-page wide">
        <div className="ghx-actions">
          <aside className="ghx-wf-list">
            <div className="ghx-side-title">Workflows</div>
            <button className={`ghx-wf ${!r.workflow ? 'on' : ''}`} onClick={() => goGh(ghPath({ v: 'actions', owner, repo }))}><WorkflowIcon size={13} />All workflows</button>
            {(wfs.data ?? []).map((w) => {
              const id = w.path.split('/').pop() ?? String(w.id);
              return <button key={w.id} className={`ghx-wf ${r.workflow === id || r.workflow === String(w.id) ? 'on' : ''}`} onClick={() => goGh(ghPath({ v: 'actions', owner, repo, workflow: id }))} title={w.path}><PlayCircle size={13} /><span className="ghx-ellipsis">{w.name}</span>{w.state !== 'active' && <span className="ghx-chip">off</span>}</button>;
            })}
          </aside>
          <div className="ghx-runs">
            <h2 className="ghx-h2">{r.workflow ? (wfs.data?.find((w) => w.path.endsWith(r.workflow!) || String(w.id) === r.workflow)?.name ?? r.workflow) : 'All workflows'}<span className="ghx-dim"> · {runs.data?.total_count?.toLocaleString() ?? '…'} runs</span>{runs.validating && <Spinner />}</h2>
            {runs.error && !runs.data ? <ErrorState error={runs.error} retry={() => void runs.refresh()} /> : !runs.data ? <SkeletonRows n={8} h={56} /> : !list.length ? <Empty icon={PlayCircle} title="No workflow runs yet" /> : (
              <div className="ghx-list">{list.map((run) => <RunRow key={run.id} run={run} owner={owner} repo={repo} />)}</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const RunRow = memo(function RunRow({ run, owner, repo }: { run: WorkflowRun; owner: string; repo: string }) {
  return (
    <button className="ghx-row run" onClick={() => goGh(`${owner}/${repo}/actions/runs/${run.id}`)}>
      <CheckIcon state={runState(run.status, run.conclusion)} size={15} />
      <div className="ghx-row-main">
        <div className="ghx-row-title"><span className="ghx-row-text">{run.display_title}</span></div>
        <div className="ghx-row-meta"><b>{run.name}</b> #{run.run_number} · {run.event.replace(/_/g, ' ')}{run.actor ? ` by ${run.actor.login}` : ''}</div>
      </div>
      <div className="ghx-row-side">
        {run.head_branch && <span className="ghx-branch static"><GitBranch size={11} />{run.head_branch}</span>}
        <span className="ghx-run-time"><RelTime iso={run.created_at} /><span className="ghx-dim">{duration(run.run_started_at ?? run.created_at, run.status === 'completed' ? run.updated_at : null)}</span></span>
      </div>
    </button>
  );
});

export function RunView({ r }: { r: { owner: string; repo: string; runId: number; jobId?: number } }) {
  const { owner, repo, runId } = r;
  const run = useGh(`run:${owner}/${repo}/${runId}`.toLowerCase(), () => api.run(owner, repo, runId), { staleMs: 10_000, pollMs: 15_000 });
  const jobs = useGh(`jobs:${owner}/${repo}/${runId}`.toLowerCase(), () => api.jobs(owner, repo, runId), { staleMs: 10_000, pollMs: 15_000 });
  const info = useRepoInfo(owner, repo);
  const canWrite = !!info.data?.permissions?.push;
  const list = jobs.data ?? [];
  const selected = list.find((j) => j.id === r.jobId) ?? list.find((j) => j.conclusion === 'failure') ?? list[0];
  const d = run.data;
  const active = d && d.status !== 'completed';
  const failed = list.some((j) => j.conclusion === 'failure');
  const act = async (what: 'all' | 'failed' | 'cancel') => {
    const ok = await attempt(() => (what === 'cancel' ? api.cancelRun(owner, repo, runId) : api.rerun(owner, repo, runId, what === 'failed')), what === 'cancel' ? 'Cancelling run' : 'Re-run requested');
    if (ok) { void run.refresh(); void jobs.refresh(); }
  };
  if (run.error && !d) return <div className="ghx-scroll"><div className="ghx-page"><ErrorState error={run.error} retry={() => void run.refresh()} /></div></div>;
  return (
    <div className="ghx-scroll">
      <div className="ghx-page wide">
        {!d ? <SkeletonRows n={4} h={60} /> : (
          <div className="ghx-run-head">
            <CheckIcon state={runState(d.status, d.conclusion)} size={18} />
            <div className="ghx-grow">
              <h1 className="ghx-dtitle sm">{d.display_title} <span className="ghx-dnum">#{d.run_number}</span></h1>
              <div className="ghx-dmeta">
                <b>{d.name}</b>
                <span className="ghx-dim">· {d.event.replace(/_/g, ' ')}</span>
                {d.head_branch && <span className="ghx-branch static"><GitBranch size={11} />{d.head_branch}</span>}
                <code className="ghx-sha" onClick={() => goGh(`${owner}/${repo}/commit/${d.head_sha}`)}>{d.head_sha.slice(0, 7)}</code>
                {d.actor && <span className="ghx-dim">· <GhAvatar src={d.actor.avatar_url} login={d.actor.login} size={14} /> {d.actor.login}</span>}
                <span className="ghx-dim">· <RelTime iso={d.created_at} /> · {duration(d.run_started_at ?? d.created_at, d.status === 'completed' ? d.updated_at : null)}{d.run_attempt && d.run_attempt > 1 ? ` · attempt ${d.run_attempt}` : ''}</span>
              </div>
            </div>
            {canWrite && (active
              ? <button className="ghx-btn sm danger" onClick={() => void act('cancel')}><Square size={12} />Cancel run</button>
              : <>{failed && <button className="ghx-btn sm" onClick={() => void act('failed')}><RotateCcw size={12} />Re-run failed jobs</button>}<button className="ghx-btn sm" onClick={() => void act('all')}><RotateCcw size={12} />Re-run all jobs</button></>)}
            <button className="ghx-icon" onClick={() => void bridge.win.openExternal(d.html_url)} aria-label="Open on github.com"><ExternalLink size={14} /></button>
          </div>
        )}
        <div className="ghx-run">
          <aside className="ghx-jobs">
            <div className="ghx-side-title">Jobs</div>
            {!jobs.data ? <SkeletonRows n={3} h={34} /> : list.map((j) => (
              <button key={j.id} className={`ghx-job ${selected?.id === j.id ? 'on' : ''}`} onClick={() => goGh(ghPath({ v: 'run', owner, repo, runId, jobId: j.id }), { replace: true })}>
                <CheckIcon state={runState(j.status, j.conclusion)} size={13} /><span className="ghx-ellipsis">{j.name}</span><span className="ghx-grow" /><span className="ghx-dim">{duration(j.started_at, j.completed_at)}</span>
              </button>
            ))}
          </aside>
          <div className="ghx-job-detail">
            {selected ? <JobLog key={selected.id} job={selected} owner={owner} repo={repo} /> : jobs.data ? <Empty icon={PlayCircle} title="No jobs" /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function JobLog({ job, owner, repo }: { job: Job; owner: string; repo: string }) {
  const done = job.status === 'completed';
  const log = useGh(`joblog:${owner}/${repo}/${job.id}/${job.status}`.toLowerCase(), () => api.jobLog(owner, repo, job.id), { staleMs: done ? 3_600_000 : 10_000, pollMs: done ? undefined : 10_000 });
  const [filter, setFilter] = useState('');
  const steps = useMemo(() => (log.data ? splitBySteps(parseLogLines(log.data), job.steps ?? []) : null), [log.data, job.steps]);
  const [open, setOpen] = useState<Record<number, boolean>>({});
  useEffect(() => {
    // open the failed step (or the running one) by default
    const s = job.steps?.find((x) => x.conclusion === 'failure') ?? job.steps?.find((x) => x.status === 'in_progress');
    if (s) setOpen({ [s.number]: true });
  }, [job.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="ghx-log">
      <div className="ghx-log-head">
        <b>{job.name}</b>
        <span className="ghx-dim">{done ? `${job.conclusion ?? 'completed'} · ${duration(job.started_at, job.completed_at)}` : 'in progress'}{job.runner_name ? ` · ${job.runner_name}` : ''}</span>
        <span className="ghx-grow" />
        <label className="ghx-jump sm"><Search size={12} /><input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search logs" /></label>
        {log.data && <button className="ghx-icon sm" title="Copy log" onClick={() => void navigator.clipboard.writeText(log.data!).then(() => toast.success('Log copied'))}><Copy size={13} /></button>}
      </div>
      {(job.steps ?? []).map((s) => {
        const sl = steps?.find((x) => x.number === s.number);
        const isOpen = !!open[s.number] || !!filter;
        const lines = sl?.lines ?? [];
        const matches = filter ? lines.filter((l) => l.text.toLowerCase().includes(filter.toLowerCase())).length : 0;
        if (filter && !matches) return null;
        return (
          <div key={s.number} className={`ghx-step ${isOpen ? 'open' : ''}`}>
            <button className="ghx-step-head" onClick={() => setOpen((o) => ({ ...o, [s.number]: !o[s.number] }))}>
              {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <CheckIcon state={runState(s.status, s.conclusion)} size={12} />
              <span>{s.name}</span>
              {filter && <span className="ghx-count">{matches}</span>}
              <span className="ghx-grow" />
              <span className="ghx-dim">{duration(s.started_at, s.completed_at)}</span>
            </button>
            {isOpen && (
              <div className="ghx-step-log">
                {log.error && !log.data ? <div className="ghx-quiet">{String((log.error as Error).message ?? log.error)} {!done && '(logs appear when the job finishes)'}</div>
                  : !steps ? <div className="ghx-center pad"><Spinner /></div>
                  : !lines.length ? <div className="ghx-quiet">No output.</div>
                  : <StepLines lines={lines} filter={filter} />}
              </div>
            )}
          </div>
        );
      })}
      {!job.steps?.length && (log.data ? <div className="ghx-step-log"><StepLines lines={parseLogLines(log.data)} filter={filter} /></div> : <div className="ghx-center pad"><Spinner /></div>)}
    </div>
  );
}

function StepLines({ lines, filter }: { lines: LogLine[]; filter: string }) {
  const groups = useMemo(() => groupLines(lines), [lines]);
  const f = filter.toLowerCase();
  let n = 0;
  return (
    <div className="ghx-loglines">
      {groups.map((g, gi) => {
        const shown = f ? g.lines.filter((l) => l.text.toLowerCase().includes(f)) : g.lines;
        const startN = n;
        n += g.lines.length + (g.title ? 1 : 0);
        if (g.title) return <LogGroup key={gi} title={g.title} lines={shown} start={startN} forceOpen={!!f} />;
        return shown.map((l, i) => <LogRow key={`${gi}:${i}`} l={l} n={startN + i + 1} />);
      })}
    </div>
  );
}

function LogGroup({ title, lines, start, forceOpen }: { title: string; lines: LogLine[]; start: number; forceOpen: boolean }) {
  const [open, setOpen] = useState(false);
  const isOpen = open || forceOpen;
  return (
    <>
      <button className="ghx-logrow group" onClick={() => setOpen((v) => !v)}><span className="ghx-ln">{start + 1}</span>{isOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}<span>{title}</span></button>
      {isOpen && lines.map((l, i) => <LogRow key={i} l={l} n={start + i + 2} indent />)}
    </>
  );
}

function LogRow({ l, n, indent }: { l: LogLine; n: number; indent?: boolean }) {
  return <div className={`ghx-logrow ${l.kind} ${indent ? 'ind' : ''}`}><span className="ghx-ln">{n}</span><span className="ghx-logtext">{l.kind === 'error' ? 'Error: ' : l.kind === 'warning' ? 'Warning: ' : ''}{l.text || ' '}</span></div>;
}
