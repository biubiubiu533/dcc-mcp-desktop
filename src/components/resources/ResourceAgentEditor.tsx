import { useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { validAvatar } from '../../windows/main/cuemesh/Avatar';
import type { AgentPlugin, AgentProfile } from '../../windows/main/cuemesh/client';
import { ProfileFields, profileForm } from '../../windows/main/cuemesh/Settings';
import {
  canToggleBinding, currentAgent, editableProfile, loadResourceAgent, saveResourceBinding,
  saveResourceProfile, type ResourceAgent,
} from './resourceAgent';
import { useResourceLabels } from './resourceLabels';

const button = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg px-3 text-xs hover:bg-[var(--dcc-hover)] disabled:opacity-50 [@media(pointer:coarse)]:min-h-11';
const action = button + ' bg-[var(--dcc-ink-btn)] text-[var(--dcc-ink-btn-fg)] hover:!bg-[var(--dcc-ink-btn)] hover:opacity-90';
interface Draft { revision: number; fields: AgentProfile }

export default function ResourceAgentEditor({ connectionRevision }: { connectionRevision: number }) {
  const labels = useResourceLabels();
  const agents = useWorkbenchStore((state) => state.cuemeshAgents);
  const activeId = useWorkbenchStore((state) => state.activeAgentId);
  const [choice, setChoice] = useState(() => activeId);
  const selected = agents.find((agent) => agent.id === choice) ?? agents[0];
  const id = selected?.id;
  const scope = useMemo(() => ({ id, connectionRevision }), [id, connectionRevision]);
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const [loaded, setLoaded] = useState<ResourceAgent>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const [notice, setNotice] = useState<'saved' | 'saveFailed' | 'bindingFailed' | 'unavailable'>();
  const [pending, setPending] = useState<AgentPlugin>();
  const saving = useRef(false);

  useEffect(() => {
    let active = true;
    setPending(undefined);
    setNotice(undefined);
    setLoaded(undefined);
    setLoading(true);
    void loadResourceAgent(scope).then((result) => {
      if (active) setLoaded(result);
    }).catch(() => { if (active) setNotice('unavailable'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [scope, version]);

  if (!selected) return <p role="status" className="p-4 text-sm">{labels.noAgents}</p>;

  const current = loaded?.profile.data.id === id ? loaded : undefined;
  const effective = current?.profile.data ?? selected;
  const draft = drafts.get(id);
  const fields = draft?.fields ?? profileForm(effective);
  const editable = editableProfile(scope, current?.profile);
  const conflict = editable && draft && current.profile.revision !== draft.revision;
  const locked = busy || loading || !editable;
  const canSave = !locked && !conflict && !!draft && !!fields.name.trim() && validAvatar(fields.avatar);
  const plugins = current?.plugins;
  const skills = current?.skills;

  function change(next?: AgentProfile) {
    setDrafts((previous) => {
      const copy = new Map(previous);
      if (next) copy.set(id, { revision: draft?.revision ?? current.profile.revision, fields: next });
      else copy.delete(id);
      return copy;
    });
    setNotice(undefined);
  }

  async function save(binding?: AgentPlugin) {
    if (saving.current || locked || !currentAgent(scope)) return;
    if (binding ? !canToggleBinding(scope, current, binding) : !canSave) return;
    saving.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      if (binding) {
        await saveResourceBinding(scope, binding);
        const refreshed = await loadResourceAgent(scope);
        if (!refreshed?.plugins?.items?.some((item) => item.id === binding.id && item.enabled === !binding.enabled)) {
          throw new Error('Unconfirmed binding');
        }
        setLoaded(refreshed);
      } else {
        const profile = await saveResourceProfile(scope, draft.revision, draft.fields);
        setLoaded({ ...current, profile });
        change();
      }
      setNotice('saved');
    } catch {
      // A refusal or an uncertain write invalidates the grant. Keep the draft until a fresh read.
      setLoaded(undefined);
      setNotice(binding ? 'bindingFailed' : 'saveFailed');
    } finally {
      saving.current = false;
      setBusy(false);
      setPending(undefined);
    }
  }

  return (
    <section aria-label={labels.agent} className="dcc-scroll-thin min-h-0 flex-1 overflow-y-auto p-4 text-sm text-[var(--dcc-text)] [container-type:inline-size]">
      <div className="mx-auto max-w-4xl space-y-4">
        <div className="flex min-w-0 items-center gap-2">
          <select aria-label={labels.agent} value={id} disabled={busy}
            className="h-10 min-w-0 flex-1 truncate rounded-lg border border-[var(--dcc-divider)] bg-[var(--dcc-pane)] px-3"
            onChange={(event) => setChoice(event.currentTarget.value)}>
            {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name || agent.id}{drafts.has(agent.id) ? ' · ' + labels.draft : ''}</option>)}
          </select>
          <button type="button" className={button} aria-label={loaded ? labels.refreshAgent : labels.retry}
            title={loaded ? labels.refreshAgent : labels.retry}
            disabled={busy || loading} onClick={() => setVersion(version + 1)}><RefreshCw size={16} /></button>
        </div>
        {loading ? <p role="status">{labels.loading}</p> : <>
          {!editable && <p role="status" className="text-[var(--dcc-secondary)]">{labels.readOnly}</p>}
          {conflict && <p role="alert">{labels.conflict}</p>}
          {notice && <p role={notice === 'saved' ? 'status' : 'alert'}>{labels[notice]}</p>}
          <div className="grid min-w-0 gap-4 [@container(min-width:680px)]:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <form className="min-w-0 space-y-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
              <fieldset disabled={locked} className="min-w-0 space-y-4 [&_.cm-avatar-preview]:size-12 [&_input]:bg-[var(--dcc-pane)] [&_textarea]:bg-[var(--dcc-pane)] [&_select]:bg-[var(--dcc-pane)]">
                <ProfileFields key={id} required profile={fields} onChange={(next) => {
                  if (!locked && editableProfile(scope, current.profile)) change(next);
                }} />
              </fieldset>
              <div className="flex items-center justify-end gap-2">
                {draft && <button className={button} type="button" disabled={busy} onClick={() => change()}>{labels.discard}</button>}
                <button className={action} type="submit" disabled={!canSave}>{labels.save}</button>
              </div>
            </form>
            <aside className="min-w-0 space-y-4 rounded-xl border border-[var(--dcc-divider)] bg-[var(--dcc-pane)] p-4 text-xs leading-5">
              <h2 className="text-sm font-semibold">{labels.effective}</h2>
              <div className="break-words [overflow-wrap:anywhere]">
                <strong>{effective.name || id}</strong>
                <p className="text-[var(--dcc-secondary)]">{[id, effective.provider, effective.model].filter(Boolean).join(' · ')}</p>
                <p>{effective.description}</p>
                {effective.capabilities?.acp && <p className="text-[var(--dcc-secondary)]">ACP · {effective.capabilities.acp}</p>}
                <details className="mt-2">
                  <summary className="cursor-pointer">{labels.instructions}</summary>
                  <p className="whitespace-pre-wrap">{effective.instructions || '—'}</p>
                </details>
              </div>
              <h3 className="border-t border-[var(--dcc-divider)] pt-3 font-semibold">{labels.capabilities}</h3>
              {skills?.status === 'supported' && skills.items?.map((skill) => (
                <div key={skill.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate" title={skill.name}>{skill.name}</span>
                  <span className="shrink-0">{skill.enabled ? labels.enabled : labels.disabled}</span>
                </div>
              ))}
              {plugins?.status === 'supported' && plugins.items?.map((plugin) => (
                <div key={plugin.id} className="space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate" title={plugin.name}>{plugin.name} · {plugin.enabled ? labels.enabled : labels.disabled}</span>
                    {canToggleBinding(scope, current, plugin) && (
                      <button className={button} type="button" disabled={locked || !!pending || !!draft}
                        onClick={() => setPending(plugin)}>{plugin.enabled ? labels.disable : labels.enable}</button>
                    )}
                  </div>
                  {pending === plugin && (
                    <div className="space-y-1 rounded-lg bg-[var(--dcc-canvas)] p-2">
                      <p className="break-all">{plugin.enabled ? labels.disable : labels.enable} · {plugin.name} · {id}</p>
                      <div className="flex flex-wrap gap-1">
                        <button className={button} type="button" disabled={busy} onClick={() => setPending(undefined)}>{labels.cancel}</button>
                        <button className={action} type="button" disabled={locked || !!draft} onClick={() => void save(plugin)}>{labels.apply}</button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
              {(skills?.status !== 'supported' || plugins?.status !== 'supported') &&
                <p className="text-[var(--dcc-secondary)]">{labels.unsupportedBindings}</p>}
            </aside>
          </div>
        </>}
      </div>
    </section>
  );
}
