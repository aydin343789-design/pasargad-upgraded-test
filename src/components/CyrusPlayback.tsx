import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Bookmark, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Flag, Heart, LoaderCircle, MessageCircle,
  MoreVertical, Network, Play, RefreshCw, SendHorizontal, Share2, ShieldBan, ShieldCheck, ShieldOff, Trash2,
  Volume2, VolumeX, X,
} from 'lucide-react';
import { CYRUS_COMMENT_LIMIT, cyrusPostKey, type CyrusComment, type CyrusProfile } from '../core/cyrus';
import { CYRUS_REPORT_REASONS, type CyrusNet, type ModerationKind } from '../core/cyrusNet';
import { cyrusMediaError } from '../core/cyrusMedia';
import { formatDurationFa, pickAvatarColor, toFaDigits } from '../core/encoding';
import { openAsset } from '../core/largeMedia';
import type { LanMesh } from '../core/lanMesh';
import type { LargeMediaReference } from '../core/types';
import { Avatar } from './Avatar';

export type NetRef = { current: CyrusNet | null };

export interface CyrusViewPost {
  id: string;
  author: string;
  profile: CyrusProfile;
  format: 'reel' | 'story';
  cover: string;
  caption: string;
  duration: number;
  mime: string;
  asset?: LargeMediaReference;
  sample?: boolean;
  sampleUrl?: string;
}

export function viewKey(post: CyrusViewPost) {
  return cyrusPostKey({ author: post.author, postId: post.id });
}

export function targetOfView(post: CyrusViewPost) {
  return { author: post.author, postId: post.id };
}

export interface CyrusReactionView {
  liked: boolean;
  likeCount: number;
  commentCount: number;
  saved: boolean;
  pendingLike: boolean;
}

export interface CyrusSocial {
  netRef: NetRef;
  owner: boolean;
  blocked: (pub: string) => boolean;
  banned: (pub: string) => boolean;
  onBlock: (pub: string, blocked: boolean) => void;
  onReport: (target: { author: string; postId: string }, reason: string) => void;
  onModerate: (kind: ModerationKind, params: { author?: string; target?: { author: string; postId: string }; reason?: string }) => void;
  notify: (message: string) => void;
}

interface PlaybackActions {
  onLike: (post: CyrusViewPost) => void;
  onComments: (post: CyrusViewPost) => void;
  onSave: (post: CyrusViewPost) => void;
  onShare: (post: CyrusViewPost) => void;
  onAuthor: (post: CyrusViewPost) => void;
  onDelete: (post: CyrusViewPost) => void;
  onMesh: () => void;
}

type MediaStatus = 'loading' | 'waiting' | 'fetching' | 'failed' | 'ready';

function useCyrusSource(post: CyrusViewPost, mesh: LanMesh | null, netRef: NetRef, version: number, active: boolean) {
  const key = post.asset?.id;
  const [entry, setEntry] = useState<{ key?: string; url?: string; status: MediaStatus; progress?: number }>();
  const src = post.sampleUrl || (entry?.key === key ? entry?.url : undefined);
  useEffect(() => {
    if (!active || !post.asset || src) return;
    const ref = post.asset;
    let keep = true;
    const controller = new AbortController();
    setEntry({ key, status: 'loading' });
    void (async () => {
      let blob: Blob | null = null;
      const item = mesh ? await mesh.storage.get(ref.id).catch(() => undefined) : undefined;
      if (!keep) return;
      if (item) {
        try { blob = await openAsset(item, ref, post.mime); } catch { blob = null; }
        if (blob) netRef.current?.registerAsset(ref, post.mime);
      }
      if (!blob) {
        const net = netRef.current;
        if (!net) { setEntry({ key, status: 'waiting' }); return; }
        setEntry({ key, status: 'fetching', progress: 0 });
        try {
          blob = await net.fetchMedia(ref, post.mime, (n) => {
            if (keep) setEntry({ key, status: 'fetching', progress: n });
          }, controller.signal);
        } catch (error) {
          if (!keep) return;
          setEntry({ key, status: (error as Error)?.name === 'AbortError' ? 'loading' : 'waiting' });
          return;
        }
      }
      if (!keep) return;
      if (blob) setEntry({ key, url: URL.createObjectURL(blob), status: 'ready' });
    })();
    return () => { keep = false; controller.abort(); };
  }, [active, key, mesh, netRef, post.asset, post.mime, src, version]);
  useEffect(() => () => { if (src?.startsWith('blob:')) URL.revokeObjectURL(src); }, [src]);
  return { src, status: src ? 'ready' as const : entry?.status ?? 'loading', progress: entry?.progress ?? 0 };
}

/** Bottom sheet with report / block / owner moderation actions for a reel. */
export function CyrusModerationSheet({ post, own, social, onClose, startWith }: {
  post: CyrusViewPost;
  own: boolean;
  social: CyrusSocial;
  onClose: () => void;
  startWith?: 'report' | 'block' | null;
}) {
  const [mode, setMode] = useState<'report' | 'block' | 'ban' | 'takedown' | null>(startWith || null);
  const [reason, setReason] = useState(CYRUS_REPORT_REASONS[0]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const target = { author: post.author, postId: post.id };
  const isBlocked = social.blocked(post.author);
  const isBanned = social.banned(post.author);

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  const run = async (action: () => void | Promise<void>, done?: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      if (done) social.notify(done);
      onClose();
    } catch (e) {
      setError((e as Error)?.message || 'انجام نشد. دوباره تلاش کنید.');
    } finally {
      setBusy(false);
    }
  };

  const reportReason = () => (reason === 'سایر موارد' && note.trim() ? `${reason}: ${note.trim().slice(0, 120)}` : reason);
  const title = mode === 'report' ? 'گزارش انتشار' : mode === 'block' ? 'مسدود کردن پیج' : mode === 'ban' ? 'مسدودسازی برای همه' : mode === 'takedown' ? 'حذف انتشار برای همه' : 'مدیریت انتشار';

  return <div className="cyrus-mod-overlay" onClick={onClose}>
    <section className="cyrus-mod-panel anim-modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
      <header>
        <div><h3>{title}</h3><small>{post.profile.name}{post.sample ? '' : ` · @${post.profile.username}`}</small></div>
        <button type="button" className="pas-icon" onClick={onClose} aria-label="بستن"><X size={19} /></button>
      </header>
      {error && <p className="pas-error" role="alert">{error}</p>}
      {mode === null && <div className="cyrus-mod-actions">
        {!own && !post.sample && <button type="button" onClick={() => setMode('report')}><Flag size={16} /> گزارش محتوای نامناسب</button>}
        {!own && !post.sample && (isBlocked
          ? <button type="button" onClick={() => void run(() => social.onBlock(post.author, false), 'پیج از فهرست مسدود خارج شد.')}><ShieldCheck size={16} /> رفع مسدودی پیج</button>
          : <button type="button" className="is-danger" onClick={() => setMode('block')}><ShieldBan size={16} /> مسدود کردن پیج</button>)}
        {social.owner && !own && !post.sample && <>
          <span className="cyrus-mod-label">اقدامات مالک برنامه (برای همهٔ کاربران)</span>
          <button type="button" className="is-danger" onClick={() => setMode('takedown')}><ShieldOff size={16} /> حذف این انتشار از کورش</button>
          {isBanned
            ? <button type="button" onClick={() => void run(() => social.onModerate('unban', { author: post.author, reason: 'رفع مسدودی توسط مالک' }), 'مسدودی این کاربر برداشته شد.')}><ShieldCheck size={16} /> رفع مسدودی کاربر</button>
            : <button type="button" className="is-danger" onClick={() => setMode('ban')}><ShieldBan size={16} /> مسدودسازی کل پیج کاربر</button>}
        </>}
        {own && <button type="button" onClick={onClose}>بستن</button>}
      </div>}
      {mode === 'report' && <form className="cyrus-mod-form" onSubmit={(e) => {
        e.preventDefault();
        void run(() => social.onReport(target, reportReason()), 'گزارش برای مالک برنامه ثبت شد.');
      }}>
        <div className="cyrus-mod-reasons" role="radiogroup" aria-label="دلیل گزارش">
          {CYRUS_REPORT_REASONS.map((item) => <label key={item}>
            <input type="radio" name="reason" value={item} checked={reason === item} onChange={() => setReason(item)} /> {item}
          </label>)}
        </div>
        {reason === 'سایر موارد' && <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} rows={2} placeholder="توضیح کوتاه (اختیاری)" dir="auto" />}
        <div className="cyrus-mod-buttons">
          <button type="button" onClick={() => setMode(null)}>بازگشت</button>
          <button type="submit" className="is-primary" disabled={busy}>{busy ? 'در حال ارسال…' : 'ارسال گزارش'}</button>
        </div>
      </form>}
      {(mode === 'block' || mode === 'ban') && <div className="cyrus-mod-form">
        <p>{mode === 'block'
          ? 'ریلزها، استوری‌ها، کامنت‌ها و پیام‌های مستقیم این کاربر روی دستگاه شما پنهان می‌شود. او متوجه نمی‌شود.'
          : 'این کاربر برای همهٔ کاربران پاسارگاد مسدود می‌شود و محتوایش در کورش نمایش داده نمی‌شود. این اقدام امضای مالک برنامه را دارد.'}</p>
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="دلیل (اختیاری، برای فهرست مدیریت)" dir="auto" />
        <div className="cyrus-mod-buttons">
          <button type="button" onClick={() => setMode(null)}>انصراف</button>
          <button type="button" className="is-danger" disabled={busy} onClick={() => void run(() => mode === 'block'
            ? social.onBlock(post.author, true)
            : social.onModerate('ban', { author: post.author, reason: note.trim() || 'محتوای خارج از عرف' }),
          mode === 'block' ? 'پیج مسدود شد.' : 'کاربر برای همه مسدود شد.')}>{busy ? 'در حال انجام…' : mode === 'block' ? 'مسدود کن' : 'مسدودسازی برای همه'}</button>
        </div>
      </div>}
      {mode === 'takedown' && <div className="cyrus-mod-form">
        <p>این ریلز از فید کورش همهٔ کاربران حذف می‌شود. برای اعمال تغییر در برنامه‌های نصب‌شده، کلید عمومی مالک باید در تنظیمات برنامه ثبت شده باشد.</p>
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={120} placeholder="دلیل (اختیاری)" dir="auto" />
        <div className="cyrus-mod-buttons">
          <button type="button" onClick={() => setMode(null)}>انصراف</button>
          <button type="button" className="is-danger" disabled={busy} onClick={() => void run(() => social.onModerate('takedown', { target, reason: note.trim() || 'نقض قوانین' }), 'انتشار برای همه حذف شد.')}>
            {busy ? 'در حال انجام…' : 'حذف برای همه'}
          </button>
        </div>
      </div>}
    </section>
  </div>;
}

interface StageProps {
  post: CyrusViewPost;
  reaction: CyrusReactionView;
  actions: PlaybackActions;
  social: CyrusSocial;
  mesh: LanMesh | null;
  assetVersion: number;
  own: boolean;
  muted: boolean;
  paused: boolean;
  onMute: () => void;
  story?: { index: number; total: number; onNext: () => void };
}

function CyrusStage({ post, reaction, actions, social, mesh, assetVersion, own, muted, paused, onMute, story }: StageProps) {
  const [retry, setRetry] = useState(0);
  const { src, status, progress } = useCyrusSource(post, mesh, social.netRef, assetVersion + retry * 1000, true);
  const isVideo = post.mime.startsWith('video/');
  const [playing, setPlaying] = useState(true);
  const [failed, setFailed] = useState(false);
  const [deletePrompt, setDeletePrompt] = useState(false);
  const [sheet, setSheet] = useState<null | 'menu' | 'report' | 'block'>(null);
  const [progressRatio, setProgressRatio] = useState(0);
  const elapsed = useRef(0);
  const video = useRef<HTMLVideoElement>(null);
  const nextStory = useRef(story?.onNext);
  nextStory.current = story?.onNext;
  const isStory = Boolean(story);

  // Live, retained likes/comments while this post is on screen.
  useEffect(() => {
    const net = social.netRef.current;
    if (!net || post.sample) return;
    return net.watchPost(targetOfView(post));
  }, [social.netRef, post.sample, post.author, post.id]);

  const toggleSound = () => {
    const nextMuted = !muted;
    onMute();
    const player = video.current;
    if (player) {
      player.muted = nextMuted;
      if (!nextMuted) {
        void player.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
      }
    }
  };

  useEffect(() => {
    const player = video.current;
    if (!player) return;
    if (paused || !playing) player.pause();
    else void player.play().catch(() => setPlaying(false));
  }, [paused, playing, src]);

  useEffect(() => {
    if (!isStory || isVideo || !src || !playing || paused) return;
    const start = performance.now() - elapsed.current;
    const timer = window.setInterval(() => {
      elapsed.current = performance.now() - start;
      const part = elapsed.current / (post.duration * 1000);
      if (part >= 1) { window.clearInterval(timer); nextStory.current?.(); }
      else setProgressRatio(part);
    }, 60);
    return () => window.clearInterval(timer);
  }, [isStory, isVideo, src, playing, paused, post.duration]);

  const percent = Math.round(progress * 100);
  const canModerate = !post.sample && !own;

  return (
    <div className={`cyrus-stage ${isStory ? 'is-story' : 'is-reel'}`}>
      {isVideo && src && !failed ? (
        <video ref={video} playsInline muted={muted} src={src} poster={post.cover} loop={!isStory} preload="auto"
          onError={() => setFailed(true)} onEnded={() => nextStory.current?.()} onTimeUpdate={(e) => {
            const { currentTime, duration } = e.currentTarget;
            if (isStory && duration > 0 && Number.isFinite(duration)) setProgressRatio(currentTime / duration);
          }} />
      ) : <img src={src && !isVideo && !failed ? src : post.cover} alt="" onError={() => { if (!isVideo && src) setFailed(true); }} />}
      {!src && !failed && <div className="cyrus-stage-status" role="status">
        {status === 'loading' ? <><LoaderCircle size={19} className="animate-spin" /> در حال آماده‌سازی پخش…</>
          : status === 'fetching' ? <><LoaderCircle size={19} className="animate-spin" /> دریافت ریلز از رله‌ها… {toFaDigits(percent)}٪</>
            : status === 'failed' ? 'باز کردن فایل دریافتی ممکن نیست.'
              : <><span>این رسانه هنوز کامل دریافت نشده است. صاحب ریلز باید آنلاین باشد یا از شبکهٔ محلی استفاده کنید.</span>
                <span className="cyrus-stage-status-actions">
                  <button type="button" onClick={() => setRetry((n) => n + 1)}><RefreshCw size={15} /> تلاش دوباره</button>
                  <button type="button" onClick={actions.onMesh}><Network size={15} /> اتصال محلی</button>
                </span></>}
      </div>}
      {failed && <div className="cyrus-stage-status" role="status">پخش این رسانه در مرورگر فعلی ممکن نیست.</div>}

      <div className="cyrus-stage-top">
        {story ? <div className="theater-bars" aria-hidden="true">{Array.from({ length: story.total }, (_, i) => <span key={i}><b style={{ width: `${i < story.index ? 100 : i === story.index ? progressRatio * 100 : 0}%` }} /></span>)}</div>
          : <span className="cyrus-stage-duration">{formatDurationFa(post.duration)}</span>}
        <button type="button" aria-label={muted ? 'فعال کردن صدا' : 'قطع صدا'} className="cyrus-sound" onClick={toggleSound} hidden={!isVideo}>{muted ? <VolumeX size={17} /> : <Volume2 size={17} />}</button>
      </div>
      {src && !failed && <button type="button" className="cyrus-play-surface" aria-label={playing ? 'توقف پخش' : 'ادامه پخش'} onClick={() => setPlaying(!playing)}>{!playing && <Play size={44} fill="currentColor" />}</button>}

      <div className="cyrus-stage-info">
        <button type="button" className="cyrus-stage-author" onClick={() => actions.onAuthor(post)} disabled={post.sample}>
          <Avatar name={post.profile.name} color={pickAvatarColor(post.author)} src={post.profile.avatar} size="sm" />
          <span><strong>{post.profile.name}</strong><small dir={post.sample ? 'rtl' : 'ltr'}>{post.sample ? 'ریلز نمونه' : `@${post.profile.username}`}</small></span>
        </button>
        {post.caption && <p dir="auto">{post.caption}</p>}
        {deletePrompt && <div className="theater-confirm"><span>این انتشار حذف شود؟</span><button type="button" onClick={() => { setDeletePrompt(false); actions.onDelete(post); }}>حذف</button><button type="button" onClick={() => setDeletePrompt(false)}>انصراف</button></div>}
      </div>
      <div className="cyrus-stage-actions" aria-label="تعامل با انتشار">
        {canModerate && <button type="button" aria-label="گزارش، مسدودسازی و مدیریت" onClick={() => setSheet('menu')}><MoreVertical size={23} /></button>}
        {!isStory && <>
          <button type="button" aria-label="پسندیدن" disabled={reaction.pendingLike} aria-pressed={reaction.liked} onClick={() => actions.onLike(post)}><Heart size={25} fill={reaction.liked ? 'currentColor' : 'none'} /><span>{toFaDigits(reaction.likeCount)}</span></button>
          <button type="button" aria-label="کامنت‌ها" onClick={() => actions.onComments(post)}><MessageCircle size={24} /><span>{toFaDigits(reaction.commentCount)}</span></button>
        </>}
        <button type="button" aria-label="اشتراک انتشار" onClick={() => actions.onShare(post)}><Share2 size={22} /></button>
        {!isStory && <button type="button" aria-label="ذخیره" aria-pressed={reaction.saved} onClick={() => actions.onSave(post)}><Bookmark size={23} fill={reaction.saved ? 'white' : 'none'} /></button>}
        {own && <button type="button" aria-label="حذف انتشار" onClick={() => setDeletePrompt(true)}><Trash2 size={20} /></button>}
      </div>
      {sheet && <CyrusModerationSheet post={post} own={own} social={social} onClose={() => setSheet(null)}
        startWith={sheet === 'menu' ? null : sheet} />}
    </div>
  );
}

export function CyrusReels({ posts, reactions, actions, social, mesh, assetVersion, myKey, paused }: {
  posts: CyrusViewPost[];
  reactions: (post: CyrusViewPost) => CyrusReactionView;
  actions: PlaybackActions;
  social: CyrusSocial;
  mesh: LanMesh | null;
  assetVersion: number;
  myKey: string;
  paused: boolean;
}) {
  const entries = posts.map(viewKey).join('|');
  const viewport = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<string, HTMLElement>());
  const [current, setCurrent] = useState(() => viewKey(posts[0]));
  const currentKey = posts.some((post) => viewKey(post) === current) ? current : viewKey(posts[0]);
  const index = posts.findIndex((post) => viewKey(post) === currentKey);
  const [muted, setMuted] = useState(true);

  useEffect(() => {
    if (!viewport.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((items) => {
      const best = items.filter((item) => item.isIntersecting && item.intersectionRatio >= .55)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      const key = best?.target.getAttribute('data-reel');
      if (key) setCurrent(key);
    }, { root: viewport.current, threshold: [.55, .85] });
    for (const node of nodes.current.values()) observer.observe(node);
    return () => observer.disconnect();
  }, [entries]);

  const move = (delta: number) => {
    const next = posts[index + delta];
    if (next) nodes.current.get(viewKey(next))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return <div className="cyrus-reels-layout">
    <div className="cyrus-reels-scroll no-scrollbar" aria-label="پخش پیوستهٔ ریلزها" ref={viewport} tabIndex={0} onKeyDown={(e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); }
    }}>
      {posts.map((post) => {
        const key = viewKey(post);
        return <article key={key} data-reel={key} className="cyrus-snap-reel" ref={(node) => { if (node) nodes.current.set(key, node); else nodes.current.delete(key); }}>
          {key === currentKey ? <CyrusStage post={post} reaction={reactions(post)} actions={actions} social={social} mesh={mesh}
            assetVersion={assetVersion} own={post.author === myKey} muted={muted} paused={paused} onMute={() => setMuted(!muted)} />
            : <button type="button" className="cyrus-reel-poster" aria-label={`پخش ${post.caption || post.profile.name}`} onClick={() => { setCurrent(key); nodes.current.get(key)?.scrollIntoView({ block: 'start' }); }}><img src={post.cover} alt="" /><Play size={26} fill="currentColor" /></button>}
        </article>;
      })}
    </div>
    <nav className="cyrus-reel-steps" aria-label="جابه‌جایی بین ریلزها">
      <button type="button" aria-label="ریلز قبلی" disabled={index <= 0} onClick={() => move(-1)}><ChevronUp size={21} /></button>
      <span>{toFaDigits(index + 1)} / {toFaDigits(posts.length)}</span>
      <button type="button" aria-label="ریلز بعدی" disabled={index >= posts.length - 1} onClick={() => move(1)}><ChevronDown size={21} /></button>
    </nav>
  </div>;
}

export function CyrusViewer({ post, index, total, actions, reaction, own, social, mesh, assetVersion, paused, onMove, onClose }: {
  post: CyrusViewPost;
  index: number;
  total: number;
  actions: PlaybackActions;
  reaction: CyrusReactionView;
  own: boolean;
  social: CyrusSocial;
  mesh: LanMesh | null;
  assetVersion: number;
  paused: boolean;
  onMove: (delta: number) => void;
  onClose: () => void;
}) {
  const story = post.format === 'story';
  const [muted, setMuted] = useState(true);
  const [startTouch, setStartTouch] = useState(0);
  const control = useRef({ onMove, onClose, paused });
  control.current = { onMove, onClose, paused };

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (control.current.paused) return;
      if (e.key === 'Escape') control.current.onClose();
      if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') control.current.onMove(1);
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') control.current.onMove(-1);
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, []);

  return <div className="cyrus-theater" role="dialog" aria-modal="true" aria-label={story ? 'نمایش استوری' : 'پخش ریلز'} inert={paused} onClick={onClose}>
    <button type="button" className="cyrus-theater-dismiss" onClick={onClose} aria-label="بستن نمایش"><X size={22} /></button>
    <div className="cyrus-theater-shell anim-modal" onClick={(e) => e.stopPropagation()} onTouchStart={(e) => setStartTouch(e.touches[0]?.clientY ?? 0)} onTouchEnd={(e) => {
      const difference = (e.changedTouches[0]?.clientY ?? startTouch) - startTouch;
      if (!story && Math.abs(difference) > 55) onMove(difference < 0 ? 1 : -1);
    }}>
      <button type="button" className="theater-step prev" aria-label="قبلی" disabled={index === 0} onClick={() => onMove(-1)}><ChevronRight size={22} /></button>
      <CyrusStage key={viewKey(post)} post={post} reaction={reaction} actions={actions} social={social} assetVersion={assetVersion} mesh={mesh}
        own={own} muted={muted} paused={paused} onMute={() => setMuted(!muted)} story={story ? { index, total, onNext: () => onMove(1) } : undefined} />
      <button type="button" className="theater-step next" aria-label="بعدی" disabled={index === total - 1 && !story} onClick={() => onMove(1)}><ChevronLeft size={22} /></button>
    </div>
  </div>;
}

export type CyrusCommentEntry = CyrusComment & { issuer: string };

export function CyrusComments({ comments, profiles, myKey, myProfile, social, post, onPost, onRemove, onClose, onAuthor }: {
  comments: CyrusCommentEntry[];
  profiles: Map<string, { profile: CyrusProfile }>;
  myKey: string;
  myProfile: CyrusProfile;
  social: CyrusSocial;
  post: CyrusViewPost;
  onPost: (text: string) => Promise<void>;
  onRemove: (comment: CyrusCommentEntry) => Promise<void>;
  onClose: () => void;
  onAuthor: (issuer: string) => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<'report' | 'block' | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && !sheet) close.current(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [sheet]);

  useEffect(() => {
    const net = social.netRef.current;
    if (!net || post.sample) return;
    return net.watchPost(targetOfView(post));
  }, [social.netRef, post.sample, post.author, post.id]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const clean = text.trim();
    if (!clean || busy) return;
    setBusy(true); setError('');
    try { await onPost(clean); setText(''); list.current?.scrollTo({ top: 0, behavior: 'smooth' }); }
    catch (error) { setError(cyrusMediaError(error, 'کامنت ثبت نشد. دوباره تلاش کنید.')); }
    finally { setBusy(false); }
  };

  return <div className="cyrus-comments-overlay" onClick={onClose}>
    <section className="cyrus-comments-panel anim-modal" role="dialog" aria-modal="true" aria-labelledby="cyrus-comments-title" onClick={(e) => e.stopPropagation()}>
      <header><div><h2 id="cyrus-comments-title">کامنت‌ها</h2><span>{toFaDigits(comments.length)} دیدگاه</span></div><button type="button" className="pas-icon" onClick={onClose} aria-label="بستن کامنت‌ها"><X size={20} /></button></header>
      <div className="cyrus-comment-list tg-scroll" aria-live="polite" ref={list}>
        {comments.length ? comments.map((comment) => {
          const author = profiles.get(comment.issuer)?.profile || comment.profile;
          const canModerate = comment.issuer !== myKey && !post.sample;
          return <article key={`${comment.issuer}:${comment.id}`} className="cyrus-comment">
            <button type="button" aria-label={`پیج ${author.name}`} disabled={!profiles.has(comment.issuer)} onClick={() => onAuthor(comment.issuer)}><Avatar name={author.name} color={pickAvatarColor(comment.issuer)} src={author.avatar} size="sm" /></button>
            <div><div className="cyrus-comment-meta"><strong>{author.name}</strong><time>{new Date(comment.createdAt).toLocaleDateString('fa-IR', { month: 'short', day: 'numeric' })}</time></div><p dir="auto">{comment.text}</p>
              {canModerate && <div className="cyrus-comment-actions">
                <button type="button" onClick={() => { social.onBlock(comment.issuer, !social.blocked(comment.issuer)); social.notify(social.blocked(comment.issuer) ? 'مسدود شد.' : 'رفع مسدودی شد.'); }}>{social.blocked(comment.issuer) ? 'رفع مسدودی' : 'مسدود کردن'}</button>
                <button type="button" onClick={() => setSheet('report')}><Flag size={12} /> گزارش</button>
              </div>}
            </div>
            {comment.issuer === myKey && <button type="button" className="pas-icon" aria-label="حذف کامنت خودم" onClick={() => { void onRemove(comment).catch(() => setError('حذف کامنت انجام نشد.')); }}><Trash2 size={15} /></button>}
          </article>;
        }) : <div className="cyrus-comment-empty"><MessageCircle size={30} strokeWidth={1.5} /><strong>هنوز کامنتی ثبت نشده</strong><p>اولین دیدگاه را بنویسید.</p></div>}
      </div>
      <form className="cyrus-comment-form" onSubmit={submit}>
        {error && <p className="pas-error" role="alert">{error}</p>}
        <div><Avatar name={myProfile.name} color={pickAvatarColor(myKey)} src={myProfile.avatar} size="sm" />
          <textarea value={text} onChange={(e) => setText(e.currentTarget.value)} aria-label="نوشتن کامنت" placeholder="دیدگاه خود را بنویسید…" dir="auto" rows={1} maxLength={CYRUS_COMMENT_LIMIT} />
          <button type="submit" disabled={!text.trim() || busy} aria-label="ارسال کامنت">{busy ? <LoaderCircle size={18} className="animate-spin" /> : <SendHorizontal size={18} />}</button>
        </div>
      </form>
      {sheet && <CyrusModerationSheet post={post} own={post.author === myKey} social={social} onClose={() => setSheet(null)} startWith={sheet} />}
    </section>
  </div>;
}
