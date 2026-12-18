// Instagram + YouTube dashboards (Phase 5).
//
// Honesty rules mirrored from the backend: connection state is the
// real OAuth state (not configured / not connected / connected as
// …), every statistic comes from Meta/Google API responses, metrics
// the APIs do not return are shown as unavailable with the reason,
// and publishing/uploading/updating always goes through a preview
// modal showing the exact payload — the backend requires the bound
// approval token from that preview. Generation results are drafts.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, BarChart3, Camera, Check, Clapperboard, Hash, History,
  Lightbulb, MessageSquare, Play, RefreshCw, Save, Search, Send,
  Sparkles, Trash2, Upload, X,
} from 'lucide-react';
import {
  createSocialDraft, deleteSocialDraft, draftSocialComment,
  generateContentIdeas, generateHashtags, generateInstagramCaption,
  generateYouTubeMetadata, getInstagramHistory, getInstagramPerformance,
  getInstagramStatus, getYouTubeAnalytics, getYouTubeHistory,
  getYouTubePerformance, getYouTubeStatus, getYouTubeUploadJob,
  listSocialDrafts, listYouTubeVideos, previewInstagramPublish,
  previewYouTubeMetadataUpdate, previewYouTubeThumbnail,
  previewYouTubeUpload, publishInstagram, searchYouTubeVideos,
  setYouTubeThumbnail, startYouTubeUpload, updateYouTubeMetadata,
} from '../services/apiService.js';
import { InstagramSettings, YouTubeSettings } from './SocialSettings.jsx';
import { showToast } from '../utils/toast.js';
import { useDialogA11y } from '../hooks/useDialogA11y.js';

const inputCls = 'w-full rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none placeholder:text-text-3 focus:border-accent';
const btnCls = 'rounded-xl border border-border bg-panel px-3 py-1.5 text-xs font-medium text-text-2 transition hover:bg-panel-2 hover:text-text disabled:opacity-50';
const primaryCls = 'rounded-xl btn-primary px-4 py-2 text-sm font-medium text-white shadow transition hover:opacity-90 disabled:opacity-50';
const cardCls = 'rounded-2xl border border-border bg-panel-2/60 px-4 py-3';

const fmt = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('en-IN'));

function StatCard({ label, value, hint }) {
  return (
    <div className={cardCls}>
      <p className="text-[11px] font-semibold uppercase tracking-wider text-text-3">{label}</p>
      <p className="mt-1 text-xl font-bold text-text">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-text-3">{hint}</p>}
    </div>
  );
}

function Section({ icon: Icon, title, children }) {
  return (
    <section className="mt-6">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-text">
        <Icon className="h-4 w-4 text-accent" />{title}
      </h3>
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

// Exact-payload approval modal. `lines` are [label, value] pairs
// rendered verbatim; approving runs onApprove exactly once.
function ApprovalModal({ title, lines, note, busy, onApprove, onClose }) {
  const dialogRef = useDialogA11y(Boolean(title), onClose);
  if (!title) return null;
  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label={title}>
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-border bg-panel p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-semibold text-text">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1 text-text-3 hover:bg-panel-2 hover:text-text">
            <X className="h-5 w-5" />
          </button>
        </div>
        <dl className="mt-4 space-y-2.5">
          {lines.map(([label, value]) => (
            <div key={label}>
              <dt className="text-[11px] font-semibold uppercase tracking-wider text-text-3">{label}</dt>
              <dd className="mt-0.5 whitespace-pre-wrap break-words text-sm text-text">{value || '—'}</dd>
            </div>
          ))}
        </dl>
        {note && <p className="mt-3 text-xs leading-relaxed text-text-3">{note}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={btnCls}>Cancel</button>
          <button type="button" onClick={onApprove} disabled={busy} className={primaryCls}>
            {busy ? 'Working…' : 'Approve and run'}
          </button>
        </div>
      </div>
    </div>
  );
}

function HistoryList({ entries }) {
  if (!entries?.length) return <p className="text-sm text-text-3">Nothing yet — real publish/upload outcomes will appear here.</p>;
  return (
    <ul className="space-y-2">
      {entries.map((e) => (
        <li key={e.id} className={cardCls}>
          <p className="text-sm text-text">{e.details || e.action}</p>
          <p className="mt-0.5 text-xs text-text-3">
            {new Date(e.timestamp).toLocaleString()} · {e.status}{e.error ? ` · ${e.error}` : ''}
          </p>
        </li>
      ))}
    </ul>
  );
}

function DraftsList({ drafts, onDelete }) {
  if (!drafts?.length) return <p className="text-sm text-text-3">No local drafts yet. Drafts never publish anything by themselves.</p>;
  return (
    <ul className="space-y-2">
      {drafts.map((d) => (
        <li key={d.id} className={`${cardCls} flex items-start gap-3`}>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-text">{d.title || d.caption?.slice(0, 80) || '(untitled draft)'}</p>
            <p className="mt-0.5 line-clamp-2 text-xs text-text-3">{d.caption || d.description || d.notes}</p>
            <p className="mt-0.5 text-xs text-text-3">{new Date(d.updatedAt).toLocaleString()}</p>
          </div>
          <button type="button" onClick={() => onDelete(d.id)} aria-label="Delete draft" className="rounded-lg p-1.5 text-text-3 hover:bg-panel hover:text-red-400">
            <Trash2 className="h-4 w-4" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function GeneratedBox({ result, text }) {
  if (!text) return null;
  return (
    <div className={cardCls}>
      <pre className="whitespace-pre-wrap break-words text-sm leading-relaxed text-text">{text}</pre>
      {result?.degraded && (
        <p className="mt-2 text-xs text-amber-400">
          Template fallback — AI unavailable{result.providerError?.message ? `: ${result.providerError.message}` : ''}. Draft only; nothing was posted.
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------
function InstagramTab() {
  const [status, setStatus] = useState(null);
  const [performance, setPerformance] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [history, setHistory] = useState([]);
  const [drafts, setDrafts] = useState([]);
  const [busy, setBusy] = useState(false);
  const [topic, setTopic] = useState('');
  const [captionResult, setCaptionResult] = useState(null);
  const [ideasResult, setIdeasResult] = useState(null);
  const [commentContext, setCommentContext] = useState('');
  const [commentResult, setCommentResult] = useState(null);
  const [publishForm, setPublishForm] = useState({ mediaType: 'image', mediaUrls: '', caption: '' });
  const [approval, setApproval] = useState(null);

  const load = useCallback(async () => {
    try {
      const st = await getInstagramStatus();
      setStatus(st);
      setDrafts(await listSocialDrafts('instagram'));
      setHistory(await getInstagramHistory());
      if (st.connected) {
        setPerformance(await getInstagramPerformance());
        setLoadError('');
      } else {
        setPerformance(null);
      }
    } catch (err) {
      setLoadError(err.message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const run = async (fn) => {
    setBusy(true);
    try { await fn(); } catch (err) { showToast(err.message, 8000); }
    setBusy(false);
  };

  const account = performance?.account;
  const insights = performance?.accountInsights;

  return (
    <div>
      <InstagramSettings />
      {loadError && <p className="mt-3 rounded-xl bg-red-900/70 px-3 py-2 text-sm text-red-100">{loadError}</p>}
      {!status?.connected && (
        <p className="mt-3 text-sm leading-relaxed text-text-3">
          Connect a professional Instagram account to see real account/media/insights here.
          Caption, hashtag, idea and comment drafting below work without a connection — they only produce drafts.
        </p>
      )}
      {account && (
        <>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatCard label="Account" value={`@${account.username || account.id}`} hint={account.name || ''} />
            <StatCard label="Followers" value={fmt(account.followersCount)} />
            <StatCard label="Following" value={fmt(account.followsCount)} />
            <StatCard label="Posts" value={fmt(account.mediaCount)} />
          </div>
          <Section icon={BarChart3} title="Performance (real Meta numbers)">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <StatCard label="Avg engagement / post" value={fmt(performance.averageEngagementPerPost)} hint="likes + comments" />
              <StatCard label="Engagement rate" value={performance.engagementRatePercent === null ? '—' : `${performance.engagementRatePercent}%`} hint="of followers" />
              <StatCard label="Account reach (day)" value={insights?.available ? fmt(insights.metrics.reach) : 'Unavailable'} hint={insights?.available ? 'Meta insights' : 'see note below'} />
            </div>
            {insights && !insights.available && <p className="text-xs leading-relaxed text-text-3">{insights.reason}</p>}
            {performance.notes?.map((n) => <p key={n} className="text-xs text-text-3">{n}</p>)}
          </Section>
          <Section icon={Camera} title="Recent media">
            {performance.topMedia?.length ? (
              <ul className="space-y-2">
                {performance.topMedia.map((m) => (
                  <li key={m.id} className={`${cardCls} flex gap-3`}>
                    {(m.thumbnailUrl || m.mediaUrl) && (
                      <img src={m.thumbnailUrl || m.mediaUrl} alt="" className="h-14 w-14 shrink-0 rounded-xl object-cover" loading="lazy" />
                    )}
                    <div className="min-w-0">
                      <p className="line-clamp-2 text-sm text-text">{m.caption || '(no caption)'}</p>
                      <p className="mt-0.5 text-xs text-text-3">
                        {m.mediaType} · {fmt(m.likeCount)} likes · {fmt(m.commentsCount)} comments
                        {m.permalink && <> · <a className="text-accent hover:underline" href={m.permalink} target="_blank" rel="noreferrer">open</a></>}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-text-3">No media returned by Meta for this account yet.</p>}
          </Section>
        </>
      )}

      <Section icon={Sparkles} title="Caption & hashtag generator (draft only)">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input className={inputCls} value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Topic, e.g. launching my college app" aria-label="Caption topic" />
          <button type="button" disabled={busy || !topic.trim()} className={primaryCls}
            onClick={() => run(async () => setCaptionResult(await generateInstagramCaption({ topic })))}>
            Generate caption
          </button>
          <button type="button" disabled={busy || !topic.trim()} className={btnCls}
            onClick={() => run(async () => {
              const r = await generateHashtags({ topic });
              setCaptionResult({ caption: (r.hashtags || []).join(' '), degraded: r.degraded, providerError: r.providerError });
            })}>
            <Hash className="mr-1 inline h-3.5 w-3.5" />Hashtags
          </button>
        </div>
        <GeneratedBox result={captionResult} text={captionResult?.caption} />
        {captionResult?.caption && (
          <button type="button" disabled={busy} className={btnCls}
            onClick={() => run(async () => {
              await createSocialDraft('instagram', { caption: captionResult.caption, hashtags: captionResult.hashtags || [] });
              showToast('Draft saved locally. Nothing was published.');
              load();
            })}>
            <Save className="mr-1 inline h-3.5 w-3.5" />Save as draft
          </button>
        )}
      </Section>

      <Section icon={Lightbulb} title="Content ideas & comment drafts">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input className={inputCls} value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="Niche/topic for ideas" aria-label="Ideas topic" />
          <button type="button" disabled={busy || !topic.trim()} className={btnCls}
            onClick={() => run(async () => setIdeasResult(await generateContentIdeas('instagram', { topic })))}>
            Get ideas
          </button>
        </div>
        <GeneratedBox result={ideasResult} text={ideasResult?.ideas} />
        <div className="flex flex-col gap-2 sm:flex-row">
          <input className={inputCls} value={commentContext} onChange={(e) => setCommentContext(e.target.value)} placeholder="Post/comment to reply to…" aria-label="Comment context" />
          <button type="button" disabled={busy || !commentContext.trim()} className={btnCls}
            onClick={() => run(async () => setCommentResult(await draftSocialComment('instagram', { context: commentContext })))}>
            <MessageSquare className="mr-1 inline h-3.5 w-3.5" />Draft reply
          </button>
        </div>
        <GeneratedBox result={commentResult} text={commentResult?.draft} />
        <p className="text-xs text-text-3">
          Comment drafts never post by themselves. Direct messages are not automated: Meta does not support
          personal-account DM automation, so this app does not promise it.
        </p>
      </Section>

      <Section icon={Send} title="Publish (approval preview first)">
        <div className="grid gap-2 sm:grid-cols-[160px_1fr]">
          <select className={inputCls} value={publishForm.mediaType} aria-label="Media type"
            onChange={(e) => setPublishForm({ ...publishForm, mediaType: e.target.value })}>
            <option value="image">Single image</option>
            <option value="reel">Reel (video)</option>
            <option value="carousel">Carousel (2–10)</option>
          </select>
          <textarea className={inputCls} rows={publishForm.mediaType === 'carousel' ? 3 : 1}
            value={publishForm.mediaUrls} placeholder="Public https media URL(s), one per line — Meta fetches the media"
            aria-label="Media URLs" onChange={(e) => setPublishForm({ ...publishForm, mediaUrls: e.target.value })} />
        </div>
        <textarea className={inputCls} rows={3} value={publishForm.caption} placeholder="Caption (exact text that will be published)"
          aria-label="Caption" onChange={(e) => setPublishForm({ ...publishForm, caption: e.target.value })} />
        <button type="button" disabled={busy || !status?.connected} className={primaryCls}
          onClick={() => run(async () => {
            const payload = {
              mediaType: publishForm.mediaType,
              mediaUrls: publishForm.mediaUrls.split('\n').map((u) => u.trim()).filter(Boolean),
              caption: publishForm.caption,
            };
            const preview = await previewInstagramPublish(payload);
            setApproval({ payload, preview: preview.preview, approvalToken: preview.approvalToken });
          })}>
          Preview publish
        </button>
        {!status?.connected && <p className="text-xs text-text-3">Connect Instagram above to publish. The preview shows the exact media URL(s) and caption before anything runs.</p>}
      </Section>

      <Section icon={Save} title="Local drafts">
        <DraftsList drafts={drafts} onDelete={(id) => run(async () => { await deleteSocialDraft('instagram', id); load(); })} />
      </Section>
      <Section icon={History} title="Publishing history">
        <HistoryList entries={history} />
      </Section>

      <ApprovalModal
        title={approval ? 'Approve Instagram publish' : ''}
        busy={busy}
        lines={approval ? [
          ['Account', approval.preview.account ? `@${approval.preview.account}` : 'Connected account'],
          ['Type', approval.preview.mediaType],
          ['Media URL(s)', approval.preview.mediaUrls.join('\n')],
          ['Caption (exact)', approval.preview.caption || '(no caption)'],
          ['Publishing quota', approval.preview.quota?.available ? `${approval.preview.quota.quotaUsage ?? '?'} / ${approval.preview.quota.quotaTotal ?? '?'} used` : 'Not returned by Meta'],
        ] : []}
        note={approval?.preview.note}
        onClose={() => setApproval(null)}
        onApprove={() => run(async () => {
          const { result } = await publishInstagram({ ...approval.payload, approvalToken: approval.approvalToken });
          showToast(`Published to Instagram${result.permalink ? `: ${result.permalink}` : ` (media ${result.mediaId})`}`, 10000);
          setApproval(null);
          load();
        })}
      />
    </div>
  );
}

// ---------------------------------------------------------------------
function YouTubeTab() {
  const [status, setStatus] = useState(null);
  const [performance, setPerformance] = useState(null);
  const [analytics, setAnalytics] = useState(null);
  const [videos, setVideos] = useState([]);
  const [loadError, setLoadError] = useState('');
  const [history, setHistory] = useState([]);
  const [drafts, setDrafts] = useState([]);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [topic, setTopic] = useState('');
  const [metadataResult, setMetadataResult] = useState(null);
  const [uploadForm, setUploadForm] = useState({ title: '', description: '', tags: '', privacyStatus: 'private' });
  const uploadFileRef = useRef(null);
  const [approval, setApproval] = useState(null);
  const [job, setJob] = useState(null);
  const [editVideoId, setEditVideoId] = useState('');
  const [editForm, setEditForm] = useState({ title: '', description: '', tags: '', privacyStatus: 'private' });
  const thumbFileRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const st = await getYouTubeStatus();
      setStatus(st);
      setDrafts(await listSocialDrafts('youtube'));
      setHistory(await getYouTubeHistory());
      if (st.connected) {
        const [perf, list, an] = await Promise.all([
          getYouTubePerformance(), listYouTubeVideos(25), getYouTubeAnalytics(),
        ]);
        setPerformance(perf);
        setVideos(list.videos || []);
        setAnalytics(an);
        setLoadError('');
      } else {
        setPerformance(null); setVideos([]); setAnalytics(null);
      }
    } catch (err) {
      setLoadError(err.message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Poll upload progress (real bytes reported by the backend).
  useEffect(() => {
    if (!job || job.status !== 'uploading') return undefined;
    const timer = setInterval(async () => {
      try {
        const next = await getYouTubeUploadJob(job.id);
        setJob(next);
        if (next.status === 'completed') {
          showToast(`Uploaded: ${next.result?.url || ''}`, 10000);
          load();
        } else if (next.status === 'failed') {
          showToast(`Upload failed: ${next.error}`, 10000);
          load();
        }
      } catch (err) {
        showToast(err.message, 8000);
        setJob(null);
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [job, load]);

  const run = async (fn) => {
    setBusy(true);
    try { await fn(); } catch (err) { showToast(err.message, 8000); }
    setBusy(false);
  };

  const channel = performance?.channel;
  const selectedVideo = videos.find((v) => v.id === editVideoId);

  return (
    <div>
      <YouTubeSettings />
      {loadError && <p className="mt-3 rounded-xl bg-red-900/70 px-3 py-2 text-sm text-red-100">{loadError}</p>}
      {!status?.connected && (
        <p className="mt-3 text-sm leading-relaxed text-text-3">
          Connect YouTube to see real channel/video/analytics data here. Metadata generation below works
          without a connection (topic-based draft only).
        </p>
      )}
      {channel && (
        <>
          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatCard label="Channel" value={channel.title || '—'} hint={channel.customUrl || ''} />
            <StatCard label="Subscribers" value={channel.subscribersHidden ? 'Hidden' : fmt(channel.subscriberCount)} />
            <StatCard label="Total views" value={fmt(channel.viewCount)} />
            <StatCard label="Videos" value={fmt(channel.videoCount)} />
          </div>
          <Section icon={BarChart3} title="Analytics (last 28 days, YouTube Analytics)">
            {analytics?.available ? (
              <>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <StatCard label="Views" value={fmt(analytics.daily.totals.views)} />
                  <StatCard label="Watch minutes" value={fmt(analytics.daily.totals.estimatedMinutesWatched)} />
                  <StatCard label="Subscribers gained" value={fmt(analytics.daily.totals.subscribersGained)} />
                  <StatCard label="Subscribers lost" value={fmt(analytics.daily.totals.subscribersLost)} />
                </div>
                {analytics.trafficSources?.rows?.length > 0 && (
                  <p className="text-xs text-text-3">
                    Traffic sources: {analytics.trafficSources.rows.map((r) => `${r.insightTrafficSourceType} (${fmt(r.views)})`).join(' · ')}
                  </p>
                )}
              </>
            ) : (
              <p className="text-sm text-text-3">{analytics?.reason || 'Analytics unavailable.'}</p>
            )}
            {performance.notes?.map((n) => <p key={n} className="text-xs text-text-3">{n}</p>)}
          </Section>
          <Section icon={Play} title="Your videos">
            <div className="flex flex-col gap-2 sm:flex-row">
              <input className={inputCls} value={search} onChange={(e) => setSearch(e.target.value)}
                placeholder="Search within your channel…" aria-label="Search your videos" />
              <button type="button" disabled={busy} className={btnCls}
                onClick={() => run(async () => {
                  const list = search.trim() ? await searchYouTubeVideos(search.trim()) : await listYouTubeVideos(25);
                  setVideos(list.videos || []);
                })}>
                <Search className="mr-1 inline h-3.5 w-3.5" />Search
              </button>
            </div>
            {videos.length ? (
              <ul className="space-y-2">
                {videos.map((v) => (
                  <li key={v.id} className={`${cardCls} flex gap-3`}>
                    {v.thumbnailUrl && <img src={v.thumbnailUrl} alt="" className="h-14 w-24 shrink-0 rounded-xl object-cover" loading="lazy" />}
                    <div className="min-w-0">
                      <p className="line-clamp-2 text-sm font-medium text-text">{v.title}</p>
                      <p className="mt-0.5 text-xs text-text-3">
                        {fmt(v.viewCount)} views · {fmt(v.likeCount)} likes · {fmt(v.commentCount)} comments · {v.privacyStatus || 'privacy unknown'}
                        {' · '}<a className="text-accent hover:underline" href={v.url} target="_blank" rel="noreferrer">watch</a>
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-text-3">No videos returned for this channel/search.</p>}
          </Section>
        </>
      )}

      <Section icon={Sparkles} title="Title / description / tags generator (draft only)">
        <div className="flex flex-col gap-2 sm:flex-row">
          <input className={inputCls} value={topic} onChange={(e) => setTopic(e.target.value)}
            placeholder="Video topic, e.g. React hooks explained" aria-label="Video topic" />
          <button type="button" disabled={busy || !topic.trim()} className={primaryCls}
            onClick={() => run(async () => setMetadataResult(await generateYouTubeMetadata({ topic })))}>
            Generate metadata
          </button>
          <button type="button" disabled={busy || !status?.connected} className={btnCls}
            onClick={() => run(async () => setMetadataResult(await generateYouTubeMetadata({ latest: true })))}>
            For my latest video
          </button>
        </div>
        <GeneratedBox result={metadataResult?.result} text={metadataResult?.result?.metadata} />
        {metadataResult?.result?.metadata && (
          <button type="button" disabled={busy} className={btnCls}
            onClick={() => run(async () => {
              await createSocialDraft('youtube', {
                title: metadataResult.video?.title || topic,
                description: metadataResult.result.metadata,
                tags: metadataResult.result.tags || [],
                hashtags: metadataResult.result.hashtags || [],
              });
              showToast('Draft saved locally. Nothing was uploaded or changed.');
              load();
            })}>
            <Save className="mr-1 inline h-3.5 w-3.5" />Save as draft
          </button>
        )}
      </Section>

      <Section icon={Upload} title="Upload a video (approval preview first)">
        <input ref={uploadFileRef} type="file" accept="video/*" className="text-sm text-text-2" aria-label="Video file" />
        <input className={inputCls} value={uploadForm.title} placeholder="Title (exact, max 100 chars)" aria-label="Upload title"
          onChange={(e) => setUploadForm({ ...uploadForm, title: e.target.value })} />
        <textarea className={inputCls} rows={3} value={uploadForm.description} placeholder="Description" aria-label="Upload description"
          onChange={(e) => setUploadForm({ ...uploadForm, description: e.target.value })} />
        <div className="grid gap-2 sm:grid-cols-2">
          <input className={inputCls} value={uploadForm.tags} placeholder="Tags, comma separated" aria-label="Upload tags"
            onChange={(e) => setUploadForm({ ...uploadForm, tags: e.target.value })} />
          <select className={inputCls} value={uploadForm.privacyStatus} aria-label="Privacy"
            onChange={(e) => setUploadForm({ ...uploadForm, privacyStatus: e.target.value })}>
            <option value="private">Private</option>
            <option value="unlisted">Unlisted</option>
            <option value="public">Public</option>
          </select>
        </div>
        <button type="button" disabled={busy || !status?.connected} className={primaryCls}
          onClick={() => run(async () => {
            const file = uploadFileRef.current?.files?.[0];
            if (!file) { showToast('Choose a video file first.'); return; }
            const metadata = {
              title: uploadForm.title, description: uploadForm.description,
              tags: uploadForm.tags.split(',').map((t) => t.trim()).filter(Boolean),
              privacyStatus: uploadForm.privacyStatus, categoryId: '22',
            };
            const preview = await previewYouTubeUpload(file, metadata);
            setApproval({ kind: 'upload', preview: preview.preview, approvalToken: preview.approvalToken, metadata });
          })}>
          Preview upload
        </button>
        <p className="text-xs leading-relaxed text-text-3">
          The preview binds to the exact file (name, size, SHA-256) + metadata + privacy. If your Google Cloud
          project has not passed YouTube&apos;s API audit, YouTube locks API uploads to <b>private</b> regardless
          of the privacy chosen — see docs/youtube.md.
        </p>
        {job && (
          <div className={cardCls}>
            <p className="text-sm text-text">
              Upload {job.status}{job.status === 'uploading' ? ` — ${job.percent}% (${fmt(job.uploadedBytes)} / ${fmt(job.totalBytes)} bytes)` : ''}
            </p>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-panel">
              <div className="h-full bg-gradient-to-r from-violet-500 to-blue-500 transition-all" style={{ width: `${job.percent || 0}%` }} />
            </div>
            {job.status === 'completed' && job.result && (
              <p className="mt-2 text-sm text-text">
                <Check className="mr-1 inline h-4 w-4 text-green-400" />
                “{job.result.title}” is {job.result.privacyStatus}:{' '}
                <a className="text-accent hover:underline" href={job.result.url} target="_blank" rel="noreferrer">{job.result.url}</a>
              </p>
            )}
            {job.status === 'failed' && <p className="mt-2 text-sm text-red-400">{job.error}</p>}
          </div>
        )}
      </Section>

      <Section icon={Clapperboard} title="Edit video metadata / thumbnail (approval preview first)">
        <select className={inputCls} value={editVideoId} aria-label="Video to edit"
          onChange={(e) => {
            const v = videos.find((x) => x.id === e.target.value);
            setEditVideoId(e.target.value);
            if (v) setEditForm({ title: v.title, description: v.description, tags: (v.tags || []).join(', '), privacyStatus: v.privacyStatus || 'private' });
          }}>
          <option value="">Choose a video…</option>
          {videos.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
        </select>
        {selectedVideo && (
          <>
            <input className={inputCls} value={editForm.title} aria-label="New title"
              onChange={(e) => setEditForm({ ...editForm, title: e.target.value })} />
            <textarea className={inputCls} rows={3} value={editForm.description} aria-label="New description"
              onChange={(e) => setEditForm({ ...editForm, description: e.target.value })} />
            <div className="grid gap-2 sm:grid-cols-2">
              <input className={inputCls} value={editForm.tags} aria-label="New tags"
                onChange={(e) => setEditForm({ ...editForm, tags: e.target.value })} />
              <select className={inputCls} value={editForm.privacyStatus} aria-label="New privacy"
                onChange={(e) => setEditForm({ ...editForm, privacyStatus: e.target.value })}>
                <option value="private">Private</option>
                <option value="unlisted">Unlisted</option>
                <option value="public">Public</option>
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={busy} className={primaryCls}
                onClick={() => run(async () => {
                  const changes = {
                    title: editForm.title, description: editForm.description,
                    tags: editForm.tags.split(',').map((t) => t.trim()).filter(Boolean),
                    privacyStatus: editForm.privacyStatus,
                  };
                  const preview = await previewYouTubeMetadataUpdate(editVideoId, changes);
                  setApproval({ kind: 'metadata', preview: preview.preview, approvalToken: preview.approvalToken });
                })}>
                Preview metadata update
              </button>
              <input ref={thumbFileRef} type="file" accept="image/jpeg,image/png" className="text-sm text-text-2" aria-label="Thumbnail image" />
              <button type="button" disabled={busy} className={btnCls}
                onClick={() => run(async () => {
                  const file = thumbFileRef.current?.files?.[0];
                  if (!file) { showToast('Choose a thumbnail image first (JPG/PNG under 2 MB).'); return; }
                  const preview = await previewYouTubeThumbnail(editVideoId, file);
                  setApproval({ kind: 'thumbnail', preview: preview.preview, approvalToken: preview.approvalToken });
                })}>
                Preview thumbnail
              </button>
            </div>
          </>
        )}
      </Section>

      <Section icon={Save} title="Local drafts">
        <DraftsList drafts={drafts} onDelete={(id) => run(async () => { await deleteSocialDraft('youtube', id); load(); })} />
      </Section>
      <Section icon={History} title="Upload / update history">
        <HistoryList entries={history} />
      </Section>

      <ApprovalModal
        title={approval ? {
          upload: 'Approve YouTube upload',
          metadata: 'Approve metadata update',
          thumbnail: 'Approve thumbnail change',
        }[approval.kind] : ''}
        busy={busy}
        lines={approval ? (
          approval.kind === 'upload' ? [
            ['File', `${approval.preview.fileName} (${fmt(approval.preview.size)} bytes)`],
            ['SHA-256', approval.preview.sha256],
            ['Title (exact)', approval.preview.metadata.title],
            ['Description (exact)', approval.preview.metadata.description || '(empty)'],
            ['Tags', (approval.preview.metadata.tags || []).join(', ') || '(none)'],
            ['Privacy', approval.preview.metadata.privacyStatus],
          ] : approval.kind === 'metadata' ? [
            ['Video', `${approval.preview.before.title} (${approval.preview.videoId})`],
            ['Title', `${approval.preview.before.title}  →  ${approval.preview.after.title}`],
            ['Description', `${approval.preview.before.description || '(empty)'}  →  ${approval.preview.after.description || '(empty)'}`],
            ['Tags', `${(approval.preview.before.tags || []).join(', ') || '(none)'}  →  ${(approval.preview.after.tags || []).join(', ') || '(none)'}`],
            ['Privacy', `${approval.preview.before.privacyStatus || '?'}  →  ${approval.preview.after.privacyStatus}`],
          ] : [
            ['Video', approval.preview.videoId],
            ['Thumbnail file', `${approval.preview.fileName} (${fmt(approval.preview.size)} bytes)`],
            ['SHA-256', approval.preview.sha256],
          ]
        ) : []}
        note={approval?.kind === 'upload' ? approval.preview.note : undefined}
        onClose={() => setApproval(null)}
        onApprove={() => run(async () => {
          if (approval.kind === 'upload') {
            const { job: started } = await startYouTubeUpload({
              pendingId: approval.preview.pendingId,
              metadata: approval.metadata,
              approvalToken: approval.approvalToken,
            });
            setJob({ ...started, status: 'uploading', percent: 0 });
            showToast('Upload started — progress below is real bytes sent.');
          } else if (approval.kind === 'metadata') {
            const { result } = await updateYouTubeMetadata(approval.preview.videoId, {
              metadata: approval.preview.after, approvalToken: approval.approvalToken,
            });
            showToast(`Metadata updated: "${result.video.title}" (${result.video.privacyStatus})`, 8000);
            load();
          } else {
            await setYouTubeThumbnail(approval.preview.videoId, {
              pendingId: approval.preview.pendingId, approvalToken: approval.approvalToken,
            });
            showToast('Thumbnail set.');
            load();
          }
          setApproval(null);
        })}
      />
    </div>
  );
}

// ---------------------------------------------------------------------
export default function SocialWorkspace({ initialTab = 'instagram', onClose }) {
  const [tab, setTab] = useState(initialTab);
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-panel/70 px-3 backdrop-blur md:px-5">
        <button type="button" onClick={onClose} aria-label="Back to chat"
          className="rounded-lg p-2 text-text-2 transition hover:bg-panel-2 hover:text-text">
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold tracking-tight">Instagram & YouTube</p>
          <p className="truncate text-xs text-text-3">Real API data only · publishing always approval-gated</p>
        </div>
        <button type="button" onClick={() => window.location.reload()} className={btnCls}>
          <RefreshCw className="mr-1 inline h-3.5 w-3.5" />Refresh
        </button>
      </header>
      <div className="flex shrink-0 gap-1 border-b border-border px-3 py-2 md:px-5">
        {[['instagram', 'Instagram', Camera], ['youtube', 'YouTube', Play]].map(([id, label, Icon]) => (
          <button key={id} type="button" onClick={() => setTab(id)}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${tab === id ? 'bg-accent-soft text-accent' : 'text-text-2 hover:bg-panel-2 hover:text-text'}`}>
            <Icon className="h-3.5 w-3.5" />{label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 pb-24 md:px-5 md:pb-4">
        <div className="mx-auto max-w-3xl pb-10">
          {tab === 'instagram' ? <InstagramTab /> : <YouTubeTab />}
        </div>
      </div>
    </div>
  );
}
