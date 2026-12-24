import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { 
  GraduationCap, 
  Plus, 
  Video, 
  Link as LinkIcon, 
  UploadCloud, 
  Edit3, 
  Trash2, 
  Search, 
  CheckCircle2, 
  AlertCircle, 
  ExternalLink, 
  X, 
  Play, 
  Pause,
  RefreshCw, 
  Clock, 
  Film, 
  ArrowUp, 
  ArrowDown, 
  ArrowRight,
  Smartphone,
  Monitor,
  Maximize2,
  Minimize2,
  Volume2,
  VolumeX,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  Sparkles,
  Image as ImageIcon,
  Save
} from 'lucide-react';
import type { TutorialVideo, AssociationTenant, WatchVideosSectionColorSettings } from '../types';
import { 
  fetchTutorialVideos, 
  createTutorialVideo, 
  updateTutorialVideo, 
  deleteTutorialVideo, 
  uploadTutorialVideoFile, 
  reorderTutorialVideos, 
  saveAllTutorialVideos,
  getCachedTutorials,
  isMainPortalWatchScope,
  PLATFORM_TUTORIALS_UPDATED_EVENT
} from '../api/tutorialsApi';
import { MAIN_PORTAL_WATCH_VIDEOS_SCOPE } from '../initialTutorials';
import { uploadImageToServer, ensurePermanentImageUrl } from '../api/imageApi';
import {
  isOversizedImageError,
  OVERSIZED_IMAGE_ERROR_MESSAGE,
} from '../utils/webpImageOptimizer';
import { getMasterAdminSession } from '../tenantStorage';
import {
  getPortalSettings,
  fetchPortalSettings,
  saveWatchVideosSectionColors,
  PORTAL_SETTINGS_EVENT,
  DEFAULT_WATCH_VIDEOS_COLORS,
} from '../portalSettingsStorage';
import { WatchVideosColorSettingsPanel } from './WatchVideosColorSettingsPanel';
import { FirebaseAdminSyncBanner } from './FirebaseAdminSyncBanner';
import { auth } from '../firebase';
import { VideoUrlInput } from './VideoUrlInput';
import { useLanguage } from '../context/LanguageContext';
import { tr } from '../i18n/tr';
import { getLocalizedAssociationName, formatLocalizedDate } from '../utils/languageEngine';
import { parseVideoUrl } from '../utils/videoUtils';
import type { Language } from '../types';

function hexToRgba(hex: string, alpha: number): string {
  const clean = (hex || '#022c22').replace('#', '').trim();
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16) || 0;
    const g = parseInt(clean[1] + clean[1], 16) || 44;
    const b = parseInt(clean[2] + clean[2], 16) || 34;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  const r = parseInt(clean.substring(0, 2), 16) || 0;
  const g = parseInt(clean.substring(2, 4), 16) || 44;
  const b = parseInt(clean.substring(4, 6), 16) || 34;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function isValidPreviewImageUrl(raw: string): boolean {
  const trimmed = (raw || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) return trimmed.length > 1;
  if (/^(blob:|data:image\/)/i.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

interface TutorialFormErrorBoundaryProps {
  children: React.ReactNode;
  onReset: () => void;
  onClose: () => void;
}

interface TutorialFormErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class TutorialFormErrorBoundary extends React.Component<
  TutorialFormErrorBoundaryProps,
  TutorialFormErrorBoundaryState
> {
  constructor(props: TutorialFormErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): TutorialFormErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : 'حدث خطأ غير متوقع داخل نموذج الفيديو.',
    };
  }

  componentDidCatch(error: unknown) {
    console.error('[TutorialFormErrorBoundary] Caught form error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          id="tutorial-form-error-boundary"
          className="bg-white rounded-3xl border-2 border-rose-300 shadow-lg p-6 space-y-4 text-center"
        >
          <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto">
            <AlertCircle className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-black text-slate-900">تعذر عرض نموذج إضافة الفيديو مؤقتاً</h3>
            <p className="text-xs text-slate-600">{this.state.message}</p>
          </div>
          <div className="flex items-center justify-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                this.props.onReset();
              }}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-black cursor-pointer"
            >
              إعادة فتح النموذج
            </button>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                this.props.onClose();
              }}
              className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
            >
              إغلاق النموذج
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

interface PlatformTutorialsSectionProps {
  activeTenantId?: string;
  tenant?: AssociationTenant;
  lang?: string;
  addToast?: (type: 'success' | 'error' | 'info' | 'warning', message: string) => void;
  isSuperAdmin?: boolean;
  isMasterPlatformAdmin?: boolean;
  currentAdminSession?: any;
  onBack?: () => void;
  customTitle?: string;
  customSubtitle?: string;
  isMainPortalSection?: boolean;
}

function extractYouTubeVideoId(url: string): string | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  const match = url
    .trim()
    .match(
      /(?:youtu\.be\/|(?:www\.|m\.)?(?:youtube\.com|youtube-nocookie\.com)\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=|shorts\/|live\/))([\w-]{11})/i
    );
  return match ? match[1] : null;
}

function getYouTubeEmbedUrl(url: string, _isShorts: boolean = false): string | null {
  const videoId = extractYouTubeVideoId(url);
  if (!videoId) return null;
  return `https://www.youtube.com/embed/${videoId}?rel=0&modestbranding=1&playsinline=1`;
}

function getYouTubeThumbnailUrl(url: string): string | null {
  const videoId = extractYouTubeVideoId(url);
  if (!videoId) return null;
  return `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`;
}

function getRawCustomThumbnailUrl(video: TutorialVideo): string {
  const raw =
    (typeof video?.thumbnailUrl === 'string' && video.thumbnailUrl.trim()) ||
    (typeof (video as any)?.coverImage === 'string' && String((video as any).coverImage).trim()) ||
    '';
  if (!raw || raw.startsWith('blob:')) return '';
  return raw;
}

function getVideoCoverImageUrl(video: TutorialVideo, failedUrl?: string): string {
  const customThumb = getRawCustomThumbnailUrl(video);
  if (customThumb && customThumb !== failedUrl) {
    return customThumb;
  }
  const ytThumb = getYouTubeThumbnailUrl(video?.videoUrl || '');
  if (ytThumb && ytThumb !== failedUrl) {
    return ytThumb;
  }
  return 'https://images.unsplash.com/photo-1551434678-e076c223a692?auto=format&fit=crop&w=1000&q=80';
}

function getVimeoEmbedUrl(url: string): string | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  const match = url
    .trim()
    .match(/vimeo\.com\/(?:channels\/(?:\w+\/)?|groups\/([^\/]*)\/videos\/|album\/(\d+)\/video\/|video\/|)(\d+)/i);
  return match ? `https://player.vimeo.com/video/${match[3]}?badge=0&autopause=0&dnt=1` : null;
}

function isUrlYouTubeShorts(url: string): boolean {
  if (typeof url !== 'string' || !url.trim()) return false;
  return (
    /youtube\.com\/shorts\//i.test(url) ||
    /youtu\.be\/shorts\//i.test(url) ||
    /instagram\.com\/(?:reel|reels)\//i.test(url) ||
    /tiktok\.com\//i.test(url)
  );
}

function isVerticalVideoUrl(url: string): boolean {
  if (typeof url !== 'string' || !url.trim()) return false;
  if (isUrlYouTubeShorts(url)) return true;
  return /[?&_](?:vertical=1|portrait=1|aspect=9:16|9x16)/i.test(url);
}

type ResolvedVideoPlayback = {
  kind: 'youtube' | 'vimeo' | 'direct' | 'unsupported' | 'invalid';
  embedUrl?: string;
  directUrl?: string;
  externalUrl?: string;
  normalizedUrl: string;
};

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function resolveTutorialVideoPlayback(rawUrl: unknown, isPortrait: boolean = false): ResolvedVideoPlayback {
  if (typeof rawUrl !== 'string') {
    return { kind: 'invalid', normalizedUrl: '' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { kind: 'invalid', normalizedUrl: '' };
  }

  const ytEmbed = getYouTubeEmbedUrl(trimmed, isPortrait);
  if (ytEmbed) {
    const ytId = extractYouTubeVideoId(trimmed);
    return {
      kind: 'youtube',
      embedUrl: ytEmbed,
      externalUrl: isSafeHttpUrl(trimmed)
        ? trimmed
        : ytId
          ? `https://www.youtube.com/watch?v=${ytId}`
          : undefined,
      normalizedUrl: trimmed,
    };
  }

  const vimeoEmbed = getVimeoEmbedUrl(trimmed);
  if (vimeoEmbed) {
    return {
      kind: 'vimeo',
      embedUrl: vimeoEmbed,
      externalUrl: isSafeHttpUrl(trimmed) ? trimmed : undefined,
      normalizedUrl: trimmed,
    };
  }

  const parsed = parseVideoUrl(trimmed);
  if (
    parsed.platform === 'direct' ||
    trimmed.startsWith('/api/videos/') ||
    trimmed.startsWith('/uploads/') ||
    trimmed.startsWith('data:video/') ||
    trimmed.startsWith('blob:')
  ) {
    const directSrc = parsed.directUrl || trimmed;
    return {
      kind: 'direct',
      directUrl: directSrc,
      externalUrl: isSafeHttpUrl(directSrc) ? directSrc : undefined,
      normalizedUrl: trimmed,
    };
  }

  if (isSafeHttpUrl(trimmed)) {
    return {
      kind: 'unsupported',
      externalUrl: trimmed,
      normalizedUrl: trimmed,
    };
  }

  return { kind: 'invalid', normalizedUrl: trimmed };
}

function probeDirectVideoDimensions(url: string): Promise<'portrait' | 'landscape' | null> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined' || !url) {
      resolve(null);
      return;
    }
    const videoEl = document.createElement('video');
    let settled = false;
    const cleanup = () => {
      videoEl.onloadedmetadata = null;
      videoEl.onerror = null;
      try {
        videoEl.removeAttribute('src');
        videoEl.load();
      } catch {
        // Ignore cleanup errors
      }
    };
    const finish = (result: 'portrait' | 'landscape' | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      cleanup();
      resolve(result);
    };
    const timer = window.setTimeout(() => finish(null), 8000);
    videoEl.preload = 'metadata';
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.onloadedmetadata = () => {
      if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        finish(videoEl.videoHeight > videoEl.videoWidth ? 'portrait' : 'landscape');
      } else {
        finish(null);
      }
    };
    videoEl.onerror = () => finish(null);
    videoEl.src = url;
  });
}

async function probeVideoUrlOrientation(url: string): Promise<'portrait' | 'landscape' | null> {
  if (!url || !url.trim()) return null;
  const trimmed = url.trim();
  if (isVerticalVideoUrl(trimmed)) return 'portrait';
  const parsed = parseVideoUrl(trimmed);
  if (parsed.platform === 'direct') {
    return probeDirectVideoDimensions(trimmed);
  }
  if (parsed.platform === 'youtube' || parsed.platform === 'vimeo') {
    try {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 4500);
      const endpoint =
        parsed.platform === 'vimeo'
          ? `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(trimmed)}`
          : `https://noembed.com/embed?url=${encodeURIComponent(trimmed)}`;
      const res = await fetch(endpoint, { signal: controller.signal });
      window.clearTimeout(timeoutId);
      if (res.ok) {
        const data = await res.json();
        if (typeof data?.width === 'number' && typeof data?.height === 'number' && data.width > 0 && data.height > 0) {
          return data.height > data.width ? 'portrait' : 'landscape';
        }
      }
    } catch {
      // Ignore oEmbed probe network/CORS failures
    }
  }
  return null;
}



function formatDurationSeconds(seconds: number): string {
  if (!seconds || isNaN(seconds) || seconds < 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

// ==================== INTERACTIVE DIRECT HTML5 VIDEO PLAYER ====================
interface DirectVideoPlayerProps {
  src: string;
  title: string;
  poster?: string;
  autoPlay?: boolean;
  isPortrait: boolean;
  onOpenShortsModal?: () => void;
  onToggleOrientation?: () => void;
  isInsideShortsModal?: boolean;
  hideOrientationControls?: boolean;
  hideFullscreenButton?: boolean;
  onDetectedDimensions?: (width: number, height: number) => void;
}

const DirectVideoPlayer: React.FC<DirectVideoPlayerProps> = ({
  src,
  title,
  poster,
  autoPlay = false,
  isPortrait,
  onOpenShortsModal,
  onToggleOrientation,
  isInsideShortsModal = false,
  hideOrientationControls = false,
  hideFullscreenButton = false,
  onDetectedDimensions,
}) => {
  const { lang } = useLanguage();
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [autoplayMutedFallback, setAutoplayMutedFallback] = useState(false);
  const [volume, setVolume] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const controlsTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setLoadError(null);
    setIsBuffering(Boolean(src && src.trim()));
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);

    if (!src || !src.trim()) {
      setLoadError(tr('رابط الفيديو غير متوفر أو غير صالح حالياً.', lang));
      setIsBuffering(false);
      return;
    }

    const v = videoRef.current;
    if (!v) return;

    const handleTimeUpdate = () => setCurrentTime(v.currentTime);
    const handleLoadedMetadata = () => {
      setDuration(v.duration || 0);
      setLoadError(null);
      if (v.videoWidth > 0 && v.videoHeight > 0 && onDetectedDimensions) {
        onDetectedDimensions(v.videoWidth, v.videoHeight);
      }
    };
    const handleCanPlay = () => {
      setIsBuffering(false);
      setLoadError(null);
    };
    const handleWaiting = () => setIsBuffering(true);
    const handlePlay = () => {
      setIsPlaying(true);
      setIsBuffering(false);
      setLoadError(null);
    };
    const handlePause = () => setIsPlaying(false);
    const handleEnded = () => setIsPlaying(false);
    const handleError = () => {
      setIsBuffering(false);
      setIsPlaying(false);
      setLoadError(tr('تعذر تحميل الفيديو. يرجى التحقق من اتصال الإنترنت أو صحة الرابط والمحاولة مرة أخرى.', lang));
    };

    v.addEventListener('timeupdate', handleTimeUpdate);
    v.addEventListener('loadedmetadata', handleLoadedMetadata);
    v.addEventListener('loadeddata', handleCanPlay);
    v.addEventListener('canplay', handleCanPlay);
    v.addEventListener('waiting', handleWaiting);
    v.addEventListener('playing', handlePlay);
    v.addEventListener('play', handlePlay);
    v.addEventListener('pause', handlePause);
    v.addEventListener('ended', handleEnded);
    v.addEventListener('error', handleError);

    if (autoPlay) {
      v.muted = false;
      setIsMuted(false);
      setAutoplayMutedFallback(false);
      v.play()
        .then(() => {
          setIsPlaying(true);
          setIsBuffering(false);
        })
        .catch(() => {
          v.muted = true;
          setIsMuted(true);
          setAutoplayMutedFallback(true);
          v.play()
            .then(() => {
              setIsPlaying(true);
              setIsBuffering(false);
            })
            .catch(() => {
              setIsBuffering(false);
            });
        });
    }

    return () => {
      v.removeEventListener('timeupdate', handleTimeUpdate);
      v.removeEventListener('loadedmetadata', handleLoadedMetadata);
      v.removeEventListener('loadeddata', handleCanPlay);
      v.removeEventListener('canplay', handleCanPlay);
      v.removeEventListener('waiting', handleWaiting);
      v.removeEventListener('playing', handlePlay);
      v.removeEventListener('play', handlePlay);
      v.removeEventListener('pause', handlePause);
      v.removeEventListener('ended', handleEnded);
      v.removeEventListener('error', handleError);
    };
  }, [src, autoPlay, retryCount]);

  useEffect(() => {
    const syncFullscreen = () => {
      setIsFullscreen(Boolean(document.fullscreenElement && document.fullscreenElement === containerRef.current));
    };
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen);
      if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    };
  }, []);

  const togglePlay = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (loadError) return;
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  };

  const handleRetry = (e: React.MouseEvent) => {
    e.stopPropagation();
    setLoadError(null);
    setIsBuffering(true);
    setRetryCount((prev) => prev + 1);
  };

  const toggleMute = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const v = videoRef.current;
    if (!v) return;
    const nextMuted = !v.muted;
    v.muted = nextMuted;
    setIsMuted(nextMuted);
    if (!nextMuted) {
      setAutoplayMutedFallback(false);
    }
    if (!nextMuted && v.volume === 0) {
      v.volume = 0.8;
      setVolume(0.8);
    }
  };

  const handleVolumeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value);
    setVolume(val);
    const v = videoRef.current;
    if (v) {
      v.volume = val;
      const muted = val === 0;
      v.muted = muted;
      setIsMuted(muted);
      if (!muted) setAutoplayMutedFallback(false);
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = parseFloat(e.target.value);
    setCurrentTime(val);
    const v = videoRef.current;
    if (v) {
      v.currentTime = val;
    }
  };

  const toggleFullscreen = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!containerRef.current) return;

    if (!document.fullscreenElement) {
      if (typeof containerRef.current.requestFullscreen === 'function') {
        containerRef.current.requestFullscreen().then(() => {
          setIsFullscreen(true);
        }).catch(() => {});
      }
    } else if (typeof document.exitFullscreen === 'function') {
      document.exitFullscreen().then(() => {
        setIsFullscreen(false);
      }).catch(() => {});
    }
  };

  const handleUserActivity = () => {
    setShowControls(true);
    if (controlsTimeoutRef.current) clearTimeout(controlsTimeoutRef.current);
    controlsTimeoutRef.current = setTimeout(() => {
      if (isPlaying) {
        setShowControls(false);
      }
    }, 3000);
  };

  const progressPercent = duration > 0 ? (currentTime / duration) * 100 : 0;

  if (loadError) {
    return (
      <div
        ref={containerRef}
        onClick={(e) => e.stopPropagation()}
        className="relative w-full h-full flex flex-col items-center justify-center bg-slate-950 text-white p-6 text-center gap-4"
      >
        <div className="w-14 h-14 rounded-2xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400">
          <AlertCircle className="w-7 h-7" />
        </div>
        <div className="space-y-1.5 max-w-md">
          <h4 className="text-sm sm:text-base font-black text-white">{title || tr('تعذر تشغيل الفيديو', lang)}</h4>
          <p className="text-xs text-slate-300 leading-relaxed">{loadError}</p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            onClick={handleRetry}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{tr('إعادة المحاولة', lang)}</span>
          </button>
          {isSafeHttpUrl(src) && (
            <a
              href={src}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white border border-white/20 text-xs font-bold transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{tr('فتح في نافذة جديدة', lang)}</span>
            </a>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      onMouseMove={handleUserActivity}
      onTouchStart={handleUserActivity}
      onClick={togglePlay}
      className="relative w-full h-full flex items-center justify-center bg-black overflow-hidden select-none cursor-pointer group"
    >
      {/* Main Crisp Video Element - Preserves exact original proportions (object-cover fills 9:16 without black bars or distortion) */}
      <video
        key={`${src}-${retryCount}`}
        ref={videoRef}
        src={src}
        poster={poster}
        playsInline
        preload="metadata"
        className={`relative z-10 w-full h-full ${
          isInsideShortsModal && isPortrait ? 'object-cover' : 'object-contain'
        } pointer-events-none`}
      >
        {tr('متصفحك لا يدعم تشغيل هذا الفيديو مباشرة.', lang)}
      </video>

      {/* Subtle Loading Spinner while Buffering */}
      {isBuffering && (
        <div className="absolute inset-0 z-25 flex items-center justify-center bg-black/35 pointer-events-none">
          <div className="w-12 h-12 rounded-full bg-black/70 border border-white/20 flex items-center justify-center text-white shadow-xl">
            <RefreshCw className="w-5 h-5 animate-spin" />
          </div>
        </div>
      )}

      {/* Tap-to-unmute pill when browser forced muted autoplay */}
      {autoplayMutedFallback && isMuted && (
        <button
          type="button"
          onClick={toggleMute}
          className="absolute top-4 start-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-full bg-black/75 hover:bg-black/90 text-white text-xs font-bold border border-white/25 backdrop-blur-md flex items-center gap-2 shadow-xl cursor-pointer"
        >
          <VolumeX className="w-4 h-4 text-amber-400" />
          <span>{tr('اضغط لتشغيل الصوت', lang)}</span>
        </button>
      )}

      {/* Center Big Play Indicator */}
      {!isPlaying && !isBuffering && (
        <div className="absolute inset-0 z-20 flex items-center justify-center pointer-events-none">
          <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-indigo-600/90 text-white flex items-center justify-center shadow-2xl backdrop-blur-md transform transition-transform group-hover:scale-110 border border-white/20">
            <Play className="w-8 h-8 sm:w-10 sm:h-10 fill-white translate-x-1" />
          </div>
        </div>
      )}

      {/* Bottom Controls Bar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`absolute bottom-0 inset-x-0 z-40 bg-gradient-to-t from-black/90 via-black/60 to-transparent p-3 sm:p-4 transition-opacity duration-300 flex flex-col gap-2 ${
          showControls || !isPlaying ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      >
        {/* Scrub Bar / Progress Bar */}
        <div className="relative w-full flex items-center group/slider">
          <input
            type="range"
            min={0}
            max={duration || 100}
            step={0.1}
            value={currentTime}
            onChange={handleSeek}
            className="w-full h-1.5 bg-white/25 rounded-lg appearance-none cursor-pointer accent-indigo-500 focus:outline-none transition-all group-hover/slider:h-2.5"
            style={{
              background: `linear-gradient(to right, #6366f1 ${progressPercent}%, rgba(255,255,255,0.2) ${progressPercent}%)`
            }}
          />
        </div>

        {/* Buttons Row */}
        <div className="flex items-center justify-between text-white text-xs gap-2">
          {/* Left: Play/Pause, Volume, Time */}
          <div className="flex items-center gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={togglePlay}
              className="p-1.5 sm:p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-all cursor-pointer"
              title={isPlaying ? tr('إيقاف مؤقت', lang) : tr('تشغيل', lang)}
            >
              {isPlaying ? <Pause className="w-4 h-4 fill-white" /> : <Play className="w-4 h-4 fill-white" />}
            </button>

            <div className="flex items-center gap-1.5 group/vol">
              <button
                type="button"
                onClick={toggleMute}
                className="p-1.5 sm:p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-all cursor-pointer"
                title={isMuted ? tr('إلغاء كتم الصوت', lang) : tr('كتم الصوت', lang)}
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="w-4 h-4 text-rose-400" />
                ) : (
                  <Volume2 className="w-4 h-4 text-white" />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={handleVolumeChange}
                className="w-12 sm:w-16 h-1 bg-white/30 rounded-lg appearance-none cursor-pointer accent-indigo-400 hidden sm:block"
                title={tr('مستوى الصوت', lang)}
              />
            </div>

            <span className="text-[11px] font-mono text-slate-300 font-bold whitespace-nowrap">
              {formatDurationSeconds(currentTime)} / {formatDurationSeconds(duration)}
            </span>
          </div>

          {/* Right: Orientation indicator, Shorts Mode, Fullscreen */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            {onToggleOrientation && !isInsideShortsModal && !hideOrientationControls && (
              <button
                type="button"
                onClick={onToggleOrientation}
                className="px-2 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-slate-200 text-[10px] font-bold flex items-center gap-1 transition-all cursor-pointer"
                title={isPortrait ? tr('عرض أفقي', lang) : tr('نمط Shorts', lang)}
              >
                {isPortrait ? (
                  <>
                    <Monitor className="w-3 h-3 text-indigo-300" />
                    <span className="hidden sm:inline">{tr('تحويل لأفقي', lang)}</span>
                  </>
                ) : (
                  <>
                    <Smartphone className="w-3 h-3 text-amber-300" />
                    <span className="hidden sm:inline">{tr('تحويل لـ Shorts', lang)}</span>
                  </>
                )}
              </button>
            )}

            {onOpenShortsModal && !isInsideShortsModal && !hideOrientationControls && isPortrait && (
              <button
                type="button"
                onClick={onOpenShortsModal}
                className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-bold flex items-center gap-1 shadow-md transition-all cursor-pointer"
                title={tr('ملء الشاشة Shorts', lang)}
              >
                <Smartphone className="w-3 h-3 text-white" />
                <span>{tr('ملء الشاشة Shorts', lang)}</span>
              </button>
            )}

            {!hideFullscreenButton && (
              <button
                type="button"
                onClick={toggleFullscreen}
                className="p-1.5 sm:p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-all cursor-pointer"
                title={tr('ملء الشاشة', lang)}
              >
                {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

// ==================== RESPONSIVE VIDEO PLAYER POPUP MODAL (9:16 PHONE SCREEN & 16:9) ====================
interface ImmersiveVideoViewerModalProps {
  video: TutorialVideo;
  allVideos: TutorialVideo[];
  getOrientation: (v: TutorialVideo) => 'portrait' | 'landscape';
  onDetectedDimensions?: (videoId: string, width: number, height: number) => void;
  onClose: () => void;
  onReturnHome?: () => void;
  onSelectVideo: (v: TutorialVideo) => void;
  forcePortrait916?: boolean;
}

const ImmersiveVideoViewerModal: React.FC<ImmersiveVideoViewerModalProps> = ({
  video,
  allVideos,
  getOrientation,
  onDetectedDimensions,
  onClose,
  onReturnHome,
  onSelectVideo,
  forcePortrait916 = false,
}) => {
  const { lang, dir } = useLanguage();
  const isClosingRef = useRef(false);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const computePreferredMode = (v: TutorialVideo): 'portrait' | 'landscape' => {
    if (forcePortrait916) return 'portrait';
    if (isVerticalVideoUrl(v?.videoUrl || '')) return 'portrait';
    return getOrientation(v);
  };

  const [viewMode, setViewMode] = useState<'portrait' | 'landscape'>(() => computePreferredMode(video));
  const [showFullDesc, setShowFullDesc] = useState(false);
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [iframeError, setIframeError] = useState(false);
  const [playerRetryKey, setPlayerRetryKey] = useState(0);

  const isPortrait = forcePortrait916 ? true : viewMode === 'portrait';
  const playback = resolveTutorialVideoPlayback(video?.videoUrl || '', isPortrait);
  const isEmbedPlayer = playback.kind === 'youtube' || playback.kind === 'vimeo';

  const currentIndex = allVideos.findIndex((v) => v.id === video.id);
  const prevVideo = currentIndex > 0 ? allVideos[currentIndex - 1] : null;
  const nextVideo = currentIndex >= 0 && currentIndex < allVideos.length - 1 ? allVideos[currentIndex + 1] : null;

  const handleClose = () => {
    if (isClosingRef.current) return;
    isClosingRef.current = true;
    onClose();
  };

  const handleCloseAndReturnHome = () => {
    if (isClosingRef.current) return;
    isClosingRef.current = true;
    onClose();
    onReturnHome?.();
  };

  // Reset per-video UI states when switching videos
  useEffect(() => {
    isClosingRef.current = false;
    setViewMode(computePreferredMode(video));
    setShowFullDesc(false);
    setIframeLoaded(false);
    setIframeError(false);
    setPlayerRetryKey(0);
  }, [video.id, video.videoUrl, forcePortrait916]);

  // Safety timeout so loading spinner never blocks an already-rendered iframe
  useEffect(() => {
    if (!isEmbedPlayer || iframeLoaded || iframeError) return;
    const timer = window.setTimeout(() => {
      setIframeLoaded(true);
    }, 5500);
    return () => window.clearTimeout(timer);
  }, [isEmbedPlayer, iframeLoaded, iframeError, video.id, playerRetryKey]);

  // Lock body scroll safely while player modal is open without altering page content or scroll position
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    if (prevOverflow !== 'hidden') {
      document.body.style.overflow = 'hidden';
    }
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  // Close on Escape key; navigate between videos with arrow keys
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
      } else if ((e.key === 'ArrowUp' || (!isPortrait && e.key === 'ArrowRight')) && prevVideo) {
        onSelectVideo(prevVideo);
      } else if ((e.key === 'ArrowDown' || (!isPortrait && e.key === 'ArrowLeft')) && nextVideo) {
        onSelectVideo(nextVideo);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [prevVideo, nextVideo, isPortrait, onSelectVideo]);

  // Touch swipe up/down navigation in 9:16 vertical mode
  const handleTouchStart = (e: React.TouchEvent) => {
    if (!isPortrait || allVideos.length <= 1 || e.touches.length !== 1) return;
    touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!isPortrait || !touchStartRef.current || e.changedTouches.length === 0) return;
    const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
    const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
    touchStartRef.current = null;
    if (Math.abs(dy) > 65 && Math.abs(dy) > Math.abs(dx) * 1.3) {
      if (dy < 0 && nextVideo) onSelectVideo(nextVideo);
      else if (dy > 0 && prevVideo) onSelectVideo(prevVideo);
    }
  };

  const handleReloadPlayer = () => {
    setIframeError(false);
    setIframeLoaded(false);
    setPlayerRetryKey((k) => k + 1);
  };

  const embedSrc = playback.embedUrl
    ? `${playback.embedUrl}${playback.embedUrl.includes('?') ? '&' : '?'}autoplay=1`
    : undefined;

  const renderPlayerBody = () => {
    if (isEmbedPlayer && embedSrc && !iframeError) {
      return (
        <>
          {!iframeLoaded && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-slate-950/90 text-white pointer-events-none">
              <RefreshCw className="w-7 h-7 animate-spin text-emerald-400" />
              <span className="text-xs font-bold text-slate-300">
                {tr('جاري تحميل مشغل الفيديو...', lang)}
              </span>
            </div>
          )}
          <iframe
            key={`${video.id}-${playerRetryKey}`}
            src={embedSrc}
            title={video?.title || tr('فيديو تعليمي', lang)}
            className="w-full h-full border-0 block"
            referrerPolicy="strict-origin-when-cross-origin"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
            allowFullScreen
            onLoad={() => setIframeLoaded(true)}
            onError={() => {
              setIframeLoaded(true);
              setIframeError(true);
            }}
          />
        </>
      );
    }

    if (playback.kind === 'direct' && playback.directUrl) {
      return (
        <DirectVideoPlayer
          key={`${video.id}-${playerRetryKey}`}
          src={playback.directUrl}
          title={video?.title || ''}
          poster={getVideoCoverImageUrl(video)}
          autoPlay={true}
          isPortrait={isPortrait}
          isInsideShortsModal={true}
          hideOrientationControls={true}
          hideFullscreenButton={false}
          onDetectedDimensions={(w, h) => onDetectedDimensions?.(video.id, w, h)}
        />
      );
    }

    return (
      /* Fallback / Error UI for Invalid, Broken, or Non-Embeddable URLs */
      <div className="w-full h-full flex flex-col items-center justify-center bg-slate-950 text-white p-6 text-center gap-4">
        <div className="w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-400/30 flex items-center justify-center text-amber-400">
          <AlertCircle className="w-7 h-7" />
        </div>
        <div className="space-y-1.5 max-w-md">
          <h4 className="text-sm sm:text-base font-black text-white">
            {playback.kind === 'unsupported'
              ? tr('هذا الرابط لا يدعم التشغيل المدمج مباشرة', lang)
              : tr('تعذر تحميل الفيديو حالياً', lang)}
          </h4>
          <p className="text-xs text-slate-300 leading-relaxed">
            {playback.kind === 'invalid'
              ? tr('رابط الفيديو غير مكتمل أو غير صالح. يرجى التأكد من الرابط أو التواصل مع إدارة المنصة.', lang)
              : tr('يمكنك إعادة المحاولة أو فتح الفيديو مباشرة في نافذة جديدة لمشاهدته بدون مشاكل.', lang)}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          {playback.kind !== 'invalid' && (
            <button
              type="button"
              onClick={handleReloadPlayer}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{tr('إعادة المحاولة', lang)}</span>
            </button>
          )}
          {playback.externalUrl && (
            <a
              href={playback.externalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{tr('فتح الفيديو في نافذة جديدة', lang)}</span>
            </a>
          )}
          <button
            type="button"
            onClick={onReturnHome ? handleCloseAndReturnHome : handleClose}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white border border-white/20 text-xs font-bold transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>{onReturnHome ? tr('الرجوع إلى الصفحة الرئيسية للمنصة', lang) : tr('إغلاق', lang)}</span>
          </button>
        </div>
      </div>
    );
  };

  const modalContent = isPortrait ? (
    /* ==================== FULL-SCREEN RESPONSIVE 9:16 VERTICAL PHONE MODE ==================== */
    <div
      id="immersive-video-viewer-modal"
      role="dialog"
      aria-modal="true"
      aria-label={video?.title || tr('مشاهدة الفيديو', lang)}
      dir={dir}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          handleClose();
        }
      }}
      className="fixed inset-0 z-[9999] bg-black sm:bg-slate-950/92 sm:backdrop-blur-md flex items-center justify-center p-0 sm:p-4 overflow-hidden"
    >
      {/* Strict 9:16 Full-Height Phone Frame (Edge-to-Edge on Mobile, Centered Full-Height 9:16 on Desktop) */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full h-[100dvh] sm:h-[94dvh] sm:w-auto sm:aspect-[9/16] sm:max-w-[calc(100vw-2rem)] bg-black sm:rounded-3xl sm:border sm:border-white/15 sm:shadow-2xl overflow-hidden"
      >
        {/* Full-Bleed 9:16 Video Player — Zero Margins, Zero Black Letterboxing */}
        <div className="absolute inset-0 w-full h-full bg-black">
          {renderPlayerBody()}
        </div>

        {/* Compact Floating Top Overlay Controls (Does Not Shrink Video or Block Bottom Player Bar) */}
        <div className="absolute top-0 inset-x-0 z-30 pointer-events-none bg-gradient-to-b from-black/80 via-black/35 to-transparent px-3 pt-3 pb-7 sm:px-4 sm:pt-3.5 flex items-center justify-between gap-2 text-white">
          {/* Start: Return to Homepage / Video Index */}
          <div className="flex items-center gap-1.5 min-w-0 pointer-events-auto">
            {onReturnHome ? (
              <button
                type="button"
                id="btn-return-home-from-video"
                onClick={handleCloseAndReturnHome}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/65 hover:bg-emerald-600 border border-white/25 backdrop-blur-md text-white text-[11px] sm:text-xs font-black transition-colors cursor-pointer shadow-lg active:scale-95 shrink-0"
                title={tr('الرجوع إلى الصفحة الرئيسية للمنصة', lang)}
              >
                <ArrowRight className="w-3.5 h-3.5 ltr:rotate-180" />
                <span className="truncate max-w-[155px] sm:max-w-[180px]">
                  {tr('الرجوع إلى الصفحة الرئيسية للمنصة', lang)}
                </span>
              </button>
            ) : (
              <span className="px-2.5 py-1 rounded-full text-[10px] font-black bg-indigo-600/90 border border-indigo-400/40 text-white shadow-sm flex items-center gap-1 shrink-0">
                <Smartphone className="w-3 h-3" />
                <span>9:16</span>
              </span>
            )}
          </div>

          {/* End: Prev/Next, External Source, Close Button */}
          <div className="flex items-center gap-1.5 shrink-0 pointer-events-auto">
            {allVideos.length > 1 && (
              <div className="flex items-center gap-1 bg-black/55 backdrop-blur-md border border-white/20 rounded-full px-1 py-0.5">
                <button
                  type="button"
                  disabled={!prevVideo}
                  onClick={() => prevVideo && onSelectVideo(prevVideo)}
                  className="p-1.5 rounded-full hover:bg-white/20 disabled:opacity-30 text-white transition-colors cursor-pointer disabled:cursor-not-allowed"
                  title={prevVideo?.title || tr('السابق', lang)}
                >
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <span className="text-[10px] font-black text-white/90 px-0.5 tabular-nums">
                  {currentIndex + 1}/{allVideos.length}
                </span>
                <button
                  type="button"
                  disabled={!nextVideo}
                  onClick={() => nextVideo && onSelectVideo(nextVideo)}
                  className="p-1.5 rounded-full hover:bg-white/20 disabled:opacity-30 text-white transition-colors cursor-pointer disabled:cursor-not-allowed"
                  title={nextVideo?.title || tr('التالي', lang)}
                >
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {playback.externalUrl && (
              <a
                href={playback.externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="p-2 rounded-full bg-black/65 hover:bg-white/25 border border-white/25 backdrop-blur-md text-white transition-colors shadow-lg"
                title={tr('فتح في نافذة جديدة', lang)}
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}

            <button
              type="button"
              id="btn-close-immersive-video"
              onClick={handleClose}
              className="px-3 py-1.5 rounded-full bg-rose-600/95 hover:bg-rose-500 border border-rose-300/40 backdrop-blur-md text-white flex items-center gap-1 text-[11px] sm:text-xs font-black transition-colors cursor-pointer shadow-lg active:scale-95"
              title={tr('إغلاق', lang)}
            >
              <X className="w-3.5 h-3.5" />
              <span>{tr('إغلاق', lang)}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  ) : (
    /* ==================== RESPONSIVE 16:9 LANDSCAPE POPUP MODAL ==================== */
    <div
      id="immersive-video-viewer-modal"
      role="dialog"
      aria-modal="true"
      aria-label={video?.title || tr('مشاهدة الفيديو', lang)}
      dir={dir}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          handleClose();
        }
      }}
      className="fixed inset-0 z-[9999] bg-slate-950/90 backdrop-blur-sm flex items-center justify-center p-2.5 sm:p-5 overflow-y-auto"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-4xl my-auto rounded-2xl sm:rounded-3xl bg-slate-950 border border-white/15 shadow-2xl overflow-hidden flex flex-col"
      >
        {/* Top Header Bar */}
        <div className="px-3.5 py-3 sm:px-5 sm:py-3.5 bg-slate-900/95 border-b border-white/10 flex items-center justify-between gap-2 text-white shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="px-2.5 py-1 rounded-full text-[10px] font-black shrink-0 flex items-center gap-1 bg-emerald-600/90 text-white border border-emerald-400/40">
              <Monitor className="w-3 h-3" />
              <span>16:9</span>
            </span>
            <h3 className="text-xs sm:text-sm font-black truncate text-white/95">
              {video?.title || tr('فيديو تعليمي', lang)}
            </h3>
            {allVideos.length > 1 && (
              <span className="hidden sm:inline-block text-[11px] font-bold text-slate-400 shrink-0">
                ({currentIndex + 1} / {allVideos.length})
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setViewMode('portrait')}
              className="p-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-white transition-colors cursor-pointer"
              title={tr('نمط Shorts', lang)}
            >
              <Smartphone className="w-4 h-4" />
            </button>

            {allVideos.length > 1 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!prevVideo}
                  onClick={() => prevVideo && onSelectVideo(prevVideo)}
                  className="p-2 rounded-xl bg-white/10 hover:bg-indigo-600 disabled:opacity-35 disabled:hover:bg-white/10 border border-white/15 text-white transition-colors cursor-pointer disabled:cursor-not-allowed"
                  title={prevVideo?.title || tr('السابق', lang)}
                >
                  <ChevronRight className="w-4 h-4 ltr:rotate-180" />
                </button>
                <button
                  type="button"
                  disabled={!nextVideo}
                  onClick={() => nextVideo && onSelectVideo(nextVideo)}
                  className="p-2 rounded-xl bg-white/10 hover:bg-indigo-600 disabled:opacity-35 disabled:hover:bg-white/10 border border-white/15 text-white transition-colors cursor-pointer disabled:cursor-not-allowed"
                  title={nextVideo?.title || tr('التالي', lang)}
                >
                  <ChevronLeft className="w-4 h-4 ltr:rotate-180" />
                </button>
              </div>
            )}

            {playback.externalUrl && (
              <a
                href={playback.externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="p-2 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-white transition-colors"
                title={tr('فتح في نافذة جديدة', lang)}
              >
                <ExternalLink className="w-4 h-4" />
              </a>
            )}

            <button
              type="button"
              id="btn-close-immersive-video"
              onClick={handleClose}
              className="px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-xl bg-rose-600 hover:bg-rose-500 border border-rose-400/40 text-white flex items-center gap-1.5 text-xs font-black transition-colors cursor-pointer shadow-md active:scale-95"
              title={tr('إغلاق', lang)}
            >
              <X className="w-4 h-4" />
              <span>{tr('إغلاق', lang)}</span>
            </button>
          </div>
        </div>

        {/* 16:9 Stage */}
        <div className="w-full bg-black flex items-center justify-center">
          <div className="relative w-full bg-black overflow-hidden aspect-video max-h-[72dvh]">
            {renderPlayerBody()}
          </div>
        </div>

        {/* Footer Metadata */}
        <div className="px-4 py-3 sm:px-5 sm:py-3.5 bg-slate-900/95 border-t border-white/10 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-emerald-300 font-bold">
              <span>{video?.addedBy || tr('الإدارة العامة للمنصة', lang)}</span>
              {video?.duration && (
                <>
                  <span>•</span>
                  <span>{video.duration}</span>
                </>
              )}
            </div>
            {video?.description && (
              <div className="text-xs text-slate-300">
                <p className={showFullDesc ? 'leading-relaxed' : 'line-clamp-2 leading-relaxed'}>
                  {video.description}
                </p>
                {video.description.length > 100 && (
                  <button
                    type="button"
                    onClick={() => setShowFullDesc((prev) => !prev)}
                    className="text-emerald-400 font-bold text-[11px] mt-0.5 hover:underline cursor-pointer"
                  >
                    {showFullDesc ? tr('عرض أقل', lang) : tr('عرض المزيد', lang)}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isEmbedPlayer && (
              <button
                type="button"
                onClick={handleReloadPlayer}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 text-[11px] font-bold transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{tr('إعادة التحميل', lang)}</span>
              </button>
            )}
            {playback.externalUrl && (
              <a
                href={playback.externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-400/30 text-emerald-200 text-[11px] font-bold transition-colors"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{tr('مشاهدة على المصدر', lang)}</span>
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
};

// ==================== MAIN PLATFORM TUTORIALS SECTION ====================
export const PlatformTutorialsSection: React.FC<PlatformTutorialsSectionProps> = ({
  activeTenantId = 'tenant_nour',
  tenant,
  lang: langProp,
  addToast,
  isSuperAdmin = false,
  isMasterPlatformAdmin = false,
  currentAdminSession,
  onBack,
  customTitle,
  customSubtitle,
  isMainPortalSection = false,
}) => {
  const { lang: contextLang, dir } = useLanguage();
  const activeLang: Language = ((langProp || contextLang) as Language);
  const [tutorials, setTutorials] = useState<TutorialVideo[]>(() => {
    const cached = getCachedTutorials(activeTenantId);
    return Array.isArray(cached) ? cached.filter((item) => item && typeof item === 'object') : [];
  });
  const [isLoading, setIsLoading] = useState(false);
  const [isReordering, setIsReordering] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  
  // Dynamic per-video orientation override & auto-detected dimensions
  const [videoOrientations, setVideoOrientations] = useState<Record<string, 'portrait' | 'landscape'>>({});
  const [detectedAspectRatios, setDetectedAspectRatios] = useState<Record<string, 'portrait' | 'landscape'>>({});
  const probedUrlsRef = useRef<Record<string, string>>({});

  // Track which videos have been clicked to start playing (when a custom cover thumbnail is set)
  const [playingVideoIds, setPlayingVideoIds] = useState<Record<string, boolean>>({});

  // Active Immersive Fullscreen Viewer Video (9:16 Shorts or 16:9 Landscape)
  const [activeShortsVideo, setActiveShortsVideo] = useState<TutorialVideo | null>(null);

  // Modal states
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [editingTutorial, setEditingTutorial] = useState<TutorialVideo | null>(null);
  const [deletingTutorial, setDeletingTutorial] = useState<TutorialVideo | null>(null);

  // Inline Quick-Add Form states (for direct adding via link + title + cover image + save)
  const [inlineTitle, setInlineTitle] = useState('');
  const [inlineVideoUrl, setInlineVideoUrl] = useState('');
  const [inlineThumbnailUrl, setInlineThumbnailUrl] = useState('');
  const [inlineThumbnailPreview, setInlineThumbnailPreview] = useState('');
  const [inlineThumbnailFilename, setInlineThumbnailFilename] = useState('');
  const [isUploadingInlineThumbnail, setIsUploadingInlineThumbnail] = useState(false);
  const [inlineFormOpen, setInlineFormOpen] = useState<boolean>(true);
  const [uploadingCardThumbnailId, setUploadingCardThumbnailId] = useState<string | null>(null);
  const [failedThumbnailUrls, setFailedThumbnailUrls] = useState<Record<string, string>>({});
  const [highlightFirebaseAuth, setHighlightFirebaseAuth] = useState<boolean>(false);

  // Modal Form states
  const [formTitle, setFormTitle] = useState('');
  const [formDescription, setFormDescription] = useState('');
  const [formSourceType, setFormSourceType] = useState<'url' | 'upload'>('url');
  const [formVideoUrl, setFormVideoUrl] = useState('');
  const [formOriginalFilename, setFormOriginalFilename] = useState('');
  const [formDuration, setFormDuration] = useState('');
  const [formAspectRatio, setFormAspectRatio] = useState<'auto' | 'portrait' | 'landscape'>('auto');
  const [detectedNotice, setDetectedNotice] = useState<string | null>(null);

  // Thumbnail (Cover Image) states for Modal
  const [formThumbnailUrl, setFormThumbnailUrl] = useState('');
  const [thumbnailPreviewUrl, setThumbnailPreviewUrl] = useState('');
  const [isUploadingThumbnail, setIsUploadingThumbnail] = useState(false);
  const [thumbnailFile, setThumbnailFile] = useState<File | null>(null);
  const [thumbnailFilename, setThumbnailFilename] = useState('');
  const [failedFormThumbPreview, setFailedFormThumbPreview] = useState(false);
  
  // Uploading & Saving states
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Section-wide "حفظ التعديلات" state & verification banners
  const [isSavingAll, setIsSavingAll] = useState(false);
  const [hasPendingChanges, setHasPendingChanges] = useState(false);
  const [hasPendingColorChanges, setHasPendingColorChanges] = useState(false);
  const [saveSuccessBanner, setSaveSuccessBanner] = useState<string | null>(null);
  const [saveErrorBanner, setSaveErrorBanner] = useState<string | null>(null);
  const [lastVerifiedAt, setLastVerifiedAt] = useState<string | null>(null);

  // Watch Videos Section dynamic color settings (synced with portal_settings database)
  const [watchColors, setWatchColors] = useState<WatchVideosSectionColorSettings>(() => ({
    ...DEFAULT_WATCH_VIDEOS_COLORS,
    ...(getPortalSettings().watchVideosColors || {}),
  }));
  const latestWatchColorsRef = useRef<WatchVideosSectionColorSettings>(watchColors);
  const hasPendingColorChangesRef = useRef<boolean>(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const thumbnailInputRef = useRef<HTMLInputElement>(null);
  const inlineThumbnailInputRef = useRef<HTMLInputElement>(null);
  const cardThumbnailInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const editorCardRef = useRef<HTMLDivElement>(null);

  const tenantName = tenant ? getLocalizedAssociationName(tenant, activeLang) : tr('جمعية النور للتنمية والتضامن', activeLang);

  // Permissions: Master Platform Super Admin in Admin Dashboard (public main portal view is viewer-only)
  const activeMasterSession = currentAdminSession || getMasterAdminSession();
  const isMasterSuperAdmin =
    !isMainPortalSection &&
    (isMasterPlatformAdmin === true ||
      isSuperAdmin === true ||
      (!!activeMasterSession &&
        (activeMasterSession.isMaster === true ||
          activeMasterSession.isMasterPlatformAdmin === true ||
          activeMasterSession.type === 'master_super_admin' ||
          activeMasterSession.role === 'super_admin')));
  const canManageVideos = isMasterSuperAdmin;

  // Synchronize watchVideosColors with backend database and live events
  useEffect(() => {
    let mounted = true;
    fetchPortalSettings()
      .then((fresh) => {
        if (mounted && fresh?.watchVideosColors && !hasPendingColorChangesRef.current) {
          const merged = {
            ...DEFAULT_WATCH_VIDEOS_COLORS,
            ...fresh.watchVideosColors,
          };
          latestWatchColorsRef.current = merged;
          setWatchColors(merged);
        }
      })
      .catch(() => {});

    const handlePortalSettingsUpdated = (e: any) => {
      if (!mounted || hasPendingColorChangesRef.current) return;
      const updated = e?.detail || getPortalSettings();
      if (updated?.watchVideosColors) {
        const merged = {
          ...DEFAULT_WATCH_VIDEOS_COLORS,
          ...updated.watchVideosColors,
        };
        latestWatchColorsRef.current = merged;
        setWatchColors(merged);
      }
    };

    window.addEventListener(PORTAL_SETTINGS_EVENT, handlePortalSettingsUpdated);
    return () => {
      mounted = false;
      window.removeEventListener(PORTAL_SETTINGS_EVENT, handlePortalSettingsUpdated);
    };
  }, []);

  // Load tutorials on mount & listen for cross-component updates within the exact same scope ONLY
  useEffect(() => {
    let isMounted = true;
    setIsLoading(true);
    const cached = getCachedTutorials(activeTenantId);
    setTutorials(Array.isArray(cached) ? cached.filter((item) => item && typeof item === 'object') : []);
    fetchTutorialVideos(activeTenantId)
      .then((data) => {
        if (isMounted) {
          setTutorials(Array.isArray(data) ? data.filter((item) => item && typeof item === 'object') : []);
          setIsLoading(false);
        }
      })
      .catch((err) => {
        console.error('Failed fetching tutorials:', err);
        if (isMounted) setIsLoading(false);
      });

    const myScope = isMainPortalWatchScope(activeTenantId)
      ? MAIN_PORTAL_WATCH_VIDEOS_SCOPE
      : 'association_tutorials';

    const handleTutorialsUpdated = (e: any) => {
      if (!isMounted || !e?.detail) return;
      if (e.detail.scope && Array.isArray(e.detail.tutorials)) {
        if (e.detail.scope === myScope) {
          setTutorials(e.detail.tutorials);
        }
      }
    };

    window.addEventListener(PLATFORM_TUTORIALS_UPDATED_EVENT, handleTutorialsUpdated);
    return () => {
      isMounted = false;
      window.removeEventListener(PLATFORM_TUTORIALS_UPDATED_EVENT, handleTutorialsUpdated);
    };
  }, [activeTenantId]);

  const getThumbnailUploadOptions = (recordId?: string) => ({
    tenantId: isMainPortalWatchScope(activeTenantId) ? 'portal' : activeTenantId,
    category: 'thumbnails',
    ...(recordId ? { recordId } : {}),
  });

  // Handle inline cover image upload (native file picker without camera capture)
  const handleInlineThumbnailSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      const errMsg = 'يرجى اختيار ملف صورة صالح لغلاف الفيديو (JPG, JPEG, PNG, WebP).';
      setSaveErrorBanner(errMsg);
      if (addToast) addToast('error', errMsg);
      return;
    }

    if (!auth.currentUser) {
      setHighlightFirebaseAuth(true);
    }

    setSaveErrorBanner(null);
    setInlineThumbnailFilename(file.name);
    const localPreview = URL.createObjectURL(file);
    setInlineThumbnailPreview(localPreview);
    setIsUploadingInlineThumbnail(true);

    const uploadOptions = getThumbnailUploadOptions(`inline-${Date.now()}`);

    try {
      const permanentUrl = await uploadImageToServer(file, uploadOptions);
      if (!permanentUrl || permanentUrl.startsWith('blob:') || permanentUrl.startsWith('data:')) {
        throw new Error('تعذر الحصول على رابط دائم لصورة الغلاف.');
      }
      setInlineThumbnailUrl(permanentUrl);
      setInlineThumbnailPreview(permanentUrl);
      if (addToast) {
        addToast(
          auth.currentUser ? 'success' : 'warning',
          auth.currentUser
            ? 'تم رفع صورة غلاف الفيديو إلى التخزين السحابي الدائم بنجاح.'
            : 'تم رفع الصورة مؤقتاً على الخادم؛ يرجى توثيق حساب المسؤول العام في Firebase أعلاه لضمان بقائها الدائم.'
        );
      }
    } catch (err: any) {
      if (isOversizedImageError(err)) {
        setInlineThumbnailUrl('');
        setInlineThumbnailPreview('');
        setInlineThumbnailFilename('');
        setSaveErrorBanner(OVERSIZED_IMAGE_ERROR_MESSAGE);
        if (addToast) addToast('error', OVERSIZED_IMAGE_ERROR_MESSAGE);
      } else {
        try {
          const fallbackUrl = await ensurePermanentImageUrl(file, uploadOptions);
          if (!fallbackUrl || fallbackUrl.startsWith('blob:') || fallbackUrl.startsWith('data:')) {
            throw new Error('تعذر الحصول على رابط دائم لصورة الغلاف.');
          }
          setInlineThumbnailUrl(fallbackUrl);
          setInlineThumbnailPreview(fallbackUrl);
          if (addToast) {
            addToast('success', 'تم رفع صورة غلاف الفيديو ومعاينتها بنجاح.');
          }
        } catch (fallbackErr: any) {
          setInlineThumbnailUrl('');
          setInlineThumbnailPreview('');
          setInlineThumbnailFilename('');
          const msg = isOversizedImageError(fallbackErr)
            ? OVERSIZED_IMAGE_ERROR_MESSAGE
            : fallbackErr?.message || 'فشل رفع صورة غلاف الفيديو، يرجى المحاولة مرة أخرى.';
          setSaveErrorBanner(msg);
          if (addToast) addToast('error', msg);
        }
      }
    } finally {
      try {
        URL.revokeObjectURL(localPreview);
      } catch {}
      setIsUploadingInlineThumbnail(false);
      if (e.target) {
        e.target.value = '';
      }
    }
  };

  // Handle uploading/changing cover image directly on an existing video card (uploads to Firebase & persists immediately)
  const handleCardThumbnailSelected = async (videoId: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      const errMsg = 'يرجى اختيار ملف صورة صالح لغلاف الفيديو (JPG, JPEG, PNG, WebP).';
      setSaveErrorBanner(errMsg);
      if (addToast) addToast('error', errMsg);
      return;
    }

    if (!auth.currentUser) {
      setHighlightFirebaseAuth(true);
    }

    setSaveErrorBanner(null);
    setSaveSuccessBanner(null);
    setUploadingCardThumbnailId(videoId);
    const uploadOptions = getThumbnailUploadOptions(videoId);

    try {
      let permanentUrl = '';
      try {
        permanentUrl = await uploadImageToServer(file, uploadOptions);
      } catch (err) {
        if (isOversizedImageError(err)) {
          throw err;
        }
        permanentUrl = await ensurePermanentImageUrl(file, uploadOptions);
      }

      if (!permanentUrl || permanentUrl.startsWith('blob:') || permanentUrl.startsWith('data:')) {
        throw new Error('تعذر الحصول على رابط دائم لصورة الغلاف من التخزين السحابي.');
      }

      // Immediately update UI and clear any prior broken-image fallback state
      setFailedThumbnailUrls((prev) => {
        if (!prev[videoId]) return prev;
        const next = { ...prev };
        delete next[videoId];
        return next;
      });
      setTutorials((prev) =>
        prev.map((t) => (t.id === videoId ? { ...t, thumbnailUrl: permanentUrl } : t))
      );
      setPlayingVideoIds((prev) => ({ ...prev, [videoId]: false }));

      // Persist immediately to Server Database & Cloud Firestore so it NEVER disappears on refresh/re-login
      const updated = await updateTutorialVideo(
        videoId,
        { thumbnailUrl: permanentUrl },
        activeTenantId,
        activeMasterSession
      );

      setTutorials((prev) =>
        prev.map((t) => (t.id === videoId ? { ...t, ...updated, thumbnailUrl: updated.thumbnailUrl || permanentUrl } : t))
      );
      setHasPendingChanges(false);
      setLastVerifiedAt(new Date().toISOString());
      setSaveSuccessBanner('تم رفع صورة غلاف الفيديو وحفظها بشكل دائم في قاعدة البيانات.');

      if (addToast) {
        addToast(
          auth.currentUser ? 'success' : 'warning',
          auth.currentUser
            ? 'تم رفع صورة غلاف الفيديو وحفظها بشكل دائم في Firebase بنجاح.'
            : 'تم حفظ صورة الغلاف على الخادم؛ يرجى توثيق حساب Firebase أعلاه لضمان مزامنتها الدائمة عبر جميع الأجهزة.'
        );
      }
    } catch (err: any) {
      const msg = err?.message || 'فشل رفع وحفظ صورة غلاف الفيديو.';
      setSaveErrorBanner(msg);
      if (addToast) addToast('error', msg);
    } finally {
      setUploadingCardThumbnailId(null);
      if (e.target) {
        e.target.value = '';
      }
    }
  };

  // Handle removing custom cover image directly on a card and persisting immediately
  const handleRemoveCardThumbnail = async (videoId: string) => {
    setTutorials((prev) =>
      prev.map((t) => (t.id === videoId ? { ...t, thumbnailUrl: '' } : t))
    );
    setFailedThumbnailUrls((prev) => {
      if (!prev[videoId]) return prev;
      const next = { ...prev };
      delete next[videoId];
      return next;
    });
    try {
      await updateTutorialVideo(videoId, { thumbnailUrl: '' }, activeTenantId, activeMasterSession);
      if (addToast) {
        addToast('info', 'تمت إزالة صورة الغلاف المخصصة وحفظ التعديل.');
      }
    } catch {
      setHasPendingChanges(true);
    }
  };

  // Handle inline editing of title or videoUrl on an existing video card
  const handleInlineCardFieldChange = (
    videoId: string,
    field: 'title' | 'videoUrl' | 'description' | 'thumbnailUrl',
    value: string
  ) => {
    setTutorials((prev) =>
      prev.map((t) => (t.id === videoId ? { ...t, [field]: value } : t))
    );
    if (field === 'thumbnailUrl') {
      setFailedThumbnailUrls((prev) => {
        if (!prev[videoId]) return prev;
        const next = { ...prev };
        delete next[videoId];
        return next;
      });
    }
    setHasPendingChanges(true);
  };

  // Handle adding a new video from the inline quick-add form
  const handleInlineAddVideo = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!canManageVideos) return;

    if (isUploadingInlineThumbnail) {
      const waitMsg = 'يرجى الانتظار حتى يكتمل رفع صورة الغلاف أولاً.';
      setSaveErrorBanner(waitMsg);
      if (addToast) addToast('warning', waitMsg);
      return;
    }

    const cleanTitle = inlineTitle.trim();
    const cleanUrl = inlineVideoUrl.trim();

    if (!cleanTitle) {
      const msg = 'يرجى إدخال عنوان الفيديو.';
      setSaveErrorBanner(msg);
      if (addToast) addToast('error', msg);
      return;
    }

    if (!cleanUrl) {
      const msg = 'يرجى إدخال رابط الفيديو.';
      setSaveErrorBanner(msg);
      if (addToast) addToast('error', msg);
      return;
    }

    setIsSavingAll(true);
    setSaveErrorBanner(null);
    setSaveSuccessBanner(null);

    try {
      let resolvedThumb = inlineThumbnailUrl.trim() || undefined;
      if (resolvedThumb && (resolvedThumb.startsWith('data:') || resolvedThumb.startsWith('blob:'))) {
        resolvedThumb = await ensurePermanentImageUrl(resolvedThumb, getThumbnailUploadOptions(`inline-${Date.now()}`));
      }

      const autoRatio = (await probeVideoUrlOrientation(cleanUrl)) || (isVerticalVideoUrl(cleanUrl) ? 'portrait' : 'auto');

      const created = await createTutorialVideo(
        {
          title: cleanTitle,
          description: '',
          sourceType: 'url',
          videoUrl: cleanUrl,
          thumbnailUrl: resolvedThumb,
          addedBy: activeMasterSession?.fullName || 'الإدارة العامة للمنصة',
          aspectRatio: autoRatio,
        },
        activeTenantId,
        activeMasterSession
      );

      const nextTutorials = [created, ...tutorials.filter((t) => t.id !== created.id)].map((t, idx) => ({
        ...t,
        order: idx + 1,
      }));

      const result = await saveAllTutorialVideos(nextTutorials, activeTenantId, activeMasterSession);
      setTutorials(result.tutorials);
      setPlayingVideoIds((prev) => ({ ...prev, [created.id]: false }));
      setInlineTitle('');
      setInlineVideoUrl('');
      setInlineThumbnailUrl('');
      setInlineThumbnailPreview('');
      setInlineThumbnailFilename('');
      setHasPendingChanges(false);
      setLastVerifiedAt(result.lastUpdated);
      setSaveSuccessBanner('تم إضافة الفيديو وحفظ التعديلات في قاعدة البيانات بنجاح');

      if (addToast) {
        addToast('success', 'تم إضافة الفيديو وحفظ التعديلات بنجاح');
      }
    } catch (err: any) {
      const errMsg = err?.message || 'حدث خطأ أثناء إضافة وحفظ الفيديو.';
      setSaveErrorBanner(errMsg);
      if (addToast) addToast('error', errMsg);
    } finally {
      setIsSavingAll(false);
    }
  };

  // Save & verify all modifications in database (Server DB + Cloud Firestore + Read-after-write verification)
  const handleSaveAllModifications = async () => {
    if (!canManageVideos) {
      if (addToast) addToast('error', 'صلاحية حفظ التعديلات محصورة بأدمن المنصة الرئيسية فقط.');
      return;
    }

    if (isUploading || isUploadingThumbnail || isUploadingInlineThumbnail || uploadingCardThumbnailId) {
      const waitMsg = 'يرجى الانتظار حتى يكتمل رفع الملفات الحالية إلى التخزين الدائم أولاً.';
      setSaveErrorBanner(waitMsg);
      if (addToast) addToast('warning', waitMsg);
      return;
    }

    // Check if the user partially filled the inline add form and clicked «حفظ التعديلات»
    const pendingInlineTitle = inlineTitle.trim();
    const pendingInlineUrl = inlineVideoUrl.trim();
    if ((pendingInlineTitle && !pendingInlineUrl) || (!pendingInlineTitle && pendingInlineUrl)) {
      const msg = !pendingInlineTitle
        ? 'يرجى إدخال عنوان الفيديو الجديد قبل حفظ التعديلات.'
        : 'يرجى إدخال رابط الفيديو الجديد قبل حفظ التعديلات.';
      setSaveErrorBanner(msg);
      if (addToast) addToast('error', msg);
      return;
    }

    setIsSavingAll(true);
    setSaveErrorBanner(null);
    setSaveSuccessBanner(null);

    try {
      // Also persist any color changes for the Watch Videos section permanently
      if (isMainPortalWatchScope(activeTenantId)) {
        window.dispatchEvent(new CustomEvent('save-watch-videos-colors-now'));
        const savedSettings = await saveWatchVideosSectionColors(latestWatchColorsRef.current);
        if (savedSettings?.watchVideosColors) {
          const verifiedColors = {
            ...DEFAULT_WATCH_VIDEOS_COLORS,
            ...savedSettings.watchVideosColors,
          };
          latestWatchColorsRef.current = verifiedColors;
          setWatchColors(verifiedColors);
        }
        hasPendingColorChangesRef.current = false;
        setHasPendingColorChanges(false);
      }

      let workingList = [...tutorials];

      // If the user filled in a new video in the inline fields and directly clicked «حفظ التعديلات», include it automatically!
      if (pendingInlineTitle && pendingInlineUrl) {
        let resolvedThumb = inlineThumbnailUrl.trim() || undefined;
        if (resolvedThumb && (resolvedThumb.startsWith('data:') || resolvedThumb.startsWith('blob:'))) {
          resolvedThumb = await ensurePermanentImageUrl(resolvedThumb, getThumbnailUploadOptions(`inline-${Date.now()}`));
        }

        const autoRatio = (await probeVideoUrlOrientation(pendingInlineUrl)) || (isVerticalVideoUrl(pendingInlineUrl) ? 'portrait' : 'auto');

        const created = await createTutorialVideo(
          {
            title: pendingInlineTitle,
            description: '',
            sourceType: 'url',
            videoUrl: pendingInlineUrl,
            thumbnailUrl: resolvedThumb,
            addedBy: activeMasterSession?.fullName || 'الإدارة العامة للمنصة',
            aspectRatio: autoRatio,
          },
          activeTenantId,
          activeMasterSession
        );

        workingList = [created, ...workingList.filter((t) => t.id !== created.id)];
        setInlineTitle('');
        setInlineVideoUrl('');
        setInlineThumbnailUrl('');
        setInlineThumbnailPreview('');
        setInlineThumbnailFilename('');
      }

      // Validate that all videos in workingList have non-empty titles and URLs
      for (const item of workingList) {
        if (!item.title || !item.title.trim()) {
          throw new Error('لا يمكن ترك عنوان الفيديو فارغاً. يرجى إدخال عنوان لكل فيديو.');
        }
        if (!item.videoUrl || !item.videoUrl.trim()) {
          throw new Error(`يرجى إدخال رابط صالح للفيديو «${item.title}».`);
        }
      }

      // Merge any runtime orientation toggles into the tutorials list before saving
      const mergedTutorials: TutorialVideo[] = workingList.map((tut, idx) => {
        const resolvedAspectRatio: 'portrait' | 'landscape' | 'auto' =
          videoOrientations[tut.id] ||
          (tut.aspectRatio === 'portrait' || tut.aspectRatio === 'landscape'
            ? tut.aspectRatio
            : detectedAspectRatios[tut.id] || (isVerticalVideoUrl(tut.videoUrl) ? 'portrait' : 'auto'));
        return {
          ...tut,
          title: tut.title.trim(),
          videoUrl: tut.videoUrl.trim(),
          aspectRatio: resolvedAspectRatio,
          order: idx + 1,
        };
      });

      const result = await saveAllTutorialVideos(mergedTutorials, activeTenantId, activeMasterSession);
      setTutorials(result.tutorials);
      setHasPendingChanges(false);
      setLastVerifiedAt(result.lastUpdated);
      setSaveSuccessBanner('تم حفظ جميع التعديلات وإعدادات الألوان بنجاح في قاعدة البيانات الدائمة');

      if (addToast) {
        addToast('success', 'تم حفظ التعديلات بنجاح');
      }

      setTimeout(() => {
        setSaveSuccessBanner((prev) =>
          prev === 'تم حفظ جميع التعديلات وإعدادات الألوان بنجاح في قاعدة البيانات الدائمة' ? null : prev
        );
      }, 6000);
    } catch (err: any) {
      console.error('Failed saving all tutorial modifications:', err);
      const errMsg = err?.message || 'حدث خطأ أثناء حفظ التعديلات في قاعدة البيانات. يرجى المحاولة مرة أخرى.';
      setSaveErrorBanner(errMsg);
      if (addToast) {
        addToast('error', errMsg);
      }
    } finally {
      setIsSavingAll(false);
    }
  };

  // Keep latest save-all handler in a ref so the window listener is attached only once
  const handleSaveAllRef = useRef(handleSaveAllModifications);
  handleSaveAllRef.current = handleSaveAllModifications;

  // Listen for top-bar save trigger from parent container if clicked there
  useEffect(() => {
    const onTriggerSave = () => {
      handleSaveAllRef.current();
    };
    window.addEventListener('trigger-save-all-tutorials', onTriggerSave);
    return () => window.removeEventListener('trigger-save-all-tutorials', onTriggerSave);
  }, []);

  // Handle Escape dismissal without locking document.body.style.overflow (prevents mobile/iframe viewport blanking)
  const isAnyManageModalOpen = isAddModalOpen || Boolean(deletingTutorial);
  const canDismissManageModalRef = useRef(true);
  canDismissManageModalRef.current = !isSaving && !isUploading && !isUploadingThumbnail;

  useEffect(() => {
    if (!isAnyManageModalOpen || typeof window === 'undefined') return;

    const handleModalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && canDismissManageModalRef.current) {
        setIsAddModalOpen(false);
        setDeletingTutorial(null);
      }
    };

    window.addEventListener('keydown', handleModalKeyDown);
    return () => {
      window.removeEventListener('keydown', handleModalKeyDown);
    };
  }, [isAnyManageModalOpen]);

  // Automatically detect original video dimensions & aspect ratio for all current & future videos
  useEffect(() => {
    let active = true;
    const probeAll = async () => {
      for (const tut of tutorials) {
        if (!tut.videoUrl) continue;
        if (probedUrlsRef.current[tut.id] === tut.videoUrl) continue;
        probedUrlsRef.current[tut.id] = tut.videoUrl;

        const parsed = parseVideoUrl(tut.videoUrl);
        if (isVerticalVideoUrl(tut.videoUrl)) {
          if (active) {
            setDetectedAspectRatios((prev) => (prev[tut.id] === 'portrait' ? prev : { ...prev, [tut.id]: 'portrait' }));
          }
          continue;
        }

        if (parsed.platform === 'direct' || tut.aspectRatio === 'auto' || !tut.aspectRatio) {
          probeVideoUrlOrientation(tut.videoUrl).then((detected) => {
            if (active && detected) {
              setDetectedAspectRatios((prev) => (prev[tut.id] === detected ? prev : { ...prev, [tut.id]: detected }));
            }
          });
        }
      }
    };
    probeAll();
    return () => {
      active = false;
    };
  }, [tutorials]);

  // Determine orientation for a specific video strictly from its original aspect ratio/dimensions
  const getVideoOrientation = (video: TutorialVideo): 'portrait' | 'landscape' => {
    if (!isMainPortalSection && videoOrientations[video.id]) {
      return videoOrientations[video.id];
    }
    if (isVerticalVideoUrl(video.videoUrl)) {
      return 'portrait';
    }
    const parsed = parseVideoUrl(video.videoUrl);
    if (parsed.platform === 'direct' && detectedAspectRatios[video.id]) {
      return detectedAspectRatios[video.id];
    }
    if (video.aspectRatio === 'portrait') return 'portrait';
    if (video.aspectRatio === 'landscape') return 'landscape';
    if (detectedAspectRatios[video.id]) {
      return detectedAspectRatios[video.id];
    }
    return 'landscape';
  };

  const handleDetectedVideoDimensions = (videoId: string, width: number, height: number) => {
    if (!width || !height) return;
    const detected: 'portrait' | 'landscape' = height > width ? 'portrait' : 'landscape';
    setDetectedAspectRatios((prev) => (prev[videoId] === detected ? prev : { ...prev, [videoId]: detected }));
  };

  const openImmersiveVideo = (video: TutorialVideo) => {
    if (!video) return;
    setActiveShortsVideo(video);
  };

  const toggleVideoOrientation = (videoId: string, current: 'portrait' | 'landscape') => {
    const next = current === 'portrait' ? 'landscape' : 'portrait';
    setVideoOrientations((prev) => ({
      ...prev,
      [videoId]: next,
    }));
    setTutorials((prev) =>
      prev.map((v) => (v.id === videoId ? { ...v, aspectRatio: next } : v))
    );
    if (canManageVideos) {
      setHasPendingChanges(true);
      updateTutorialVideo(videoId, { aspectRatio: next }, activeTenantId, activeMasterSession).catch(() => {});
    }
    if (addToast) {
      addToast(
        'info',
        next === 'portrait'
          ? 'تم التحويل إلى نمط Shorts عمودي (9:16). اضغط «حفظ التعديلات» لتثبيت الإعداد.'
          : 'تم التحويل إلى نمط شاشة عريضة أفقي (16:9). اضغط «حفظ التعديلات» لتثبيت الإعداد.'
      );
    }
  };

  const scrollToEditorCard = () => {
    if (typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      try {
        editorCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch {
        // Ignore smooth scroll errors on legacy browsers
      }
    });
  };

  const openAddModal = () => {
    if (!canManageVideos) {
      if (addToast) addToast('error', 'صلاحية إضافة الفيديوهات محصورة بأدمن المنصة الرئيسية فقط.');
      return;
    }
    setEditingTutorial(null);
    setFormTitle('');
    setFormDescription('');
    setFormSourceType('url');
    setFormVideoUrl('');
    setFormOriginalFilename('');
    setFormDuration('');
    setFormAspectRatio('auto');
    setDetectedNotice(null);
    setFormThumbnailUrl('');
    setThumbnailPreviewUrl('');
    setFailedFormThumbPreview(false);
    setIsUploadingThumbnail(false);
    setThumbnailFile(null);
    setThumbnailFilename('');
    setUploadedFile(null);
    setUploadProgress(0);
    setFormError(null);
    setIsAddModalOpen(true);
    scrollToEditorCard();
  };

  const openEditModal = (tut: TutorialVideo) => {
    if (!canManageVideos) {
      if (addToast) addToast('error', 'صلاحية تعديل الفيديوهات محصورة بأدمن المنصة الرئيسية فقط.');
      return;
    }
    setEditingTutorial(tut);
    setFormTitle(tut.title);
    setFormDescription(tut.description || '');
    setFormSourceType(tut.sourceType);
    setFormVideoUrl(tut.videoUrl);
    setFormOriginalFilename(tut.originalFilename || '');
    setFormDuration(tut.duration || '');
    setFormAspectRatio(tut.aspectRatio || (isUrlYouTubeShorts(tut.videoUrl) ? 'portrait' : 'landscape'));
    setDetectedNotice(null);
    setFormThumbnailUrl(tut.thumbnailUrl || '');
    setThumbnailPreviewUrl(tut.thumbnailUrl || '');
    setFailedFormThumbPreview(false);
    setIsUploadingThumbnail(false);
    setThumbnailFile(null);
    setThumbnailFilename(tut.thumbnailUrl ? tut.thumbnailUrl.split('/').pop() || 'thumbnail.jpg' : '');
    setUploadedFile(null);
    setUploadProgress(0);
    setFormError(null);
    setIsAddModalOpen(true);
    scrollToEditorCard();
  };

  // Handle selecting a video cover image (Thumbnail) from device
  const handleThumbnailSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      setFormError('يرجى اختيار ملف صورة صالح لغلاف الفيديو (PNG, JPG, WEBP...).');
      return;
    }

    if (!auth.currentUser) {
      setHighlightFirebaseAuth(true);
    }

    setFormError(null);
    setThumbnailFile(file);
    setThumbnailFilename(file.name);

    // Show immediate preview before saving
    const localPreview = URL.createObjectURL(file);
    setThumbnailPreviewUrl(localPreview);
    setIsUploadingThumbnail(true);

    const uploadOptions = getThumbnailUploadOptions(editingTutorial?.id || `tut-${Date.now()}`);

    try {
      const permanentUrl = await uploadImageToServer(file, uploadOptions);
      if (!permanentUrl || permanentUrl.startsWith('blob:') || permanentUrl.startsWith('data:')) {
        throw new Error('تعذر الحصول على رابط دائم لصورة الغلاف.');
      }
      setFormThumbnailUrl(permanentUrl);
      setThumbnailPreviewUrl(permanentUrl);
      if (addToast) {
        addToast(
          auth.currentUser ? 'success' : 'warning',
          auth.currentUser
            ? 'تم رفع صورة غلاف الفيديو إلى التخزين السحابي الدائم بنجاح.'
            : 'تم رفع الصورة على الخادم؛ يرجى توثيق حساب Firebase لضمان حفظها السحابي الدائم.'
        );
      }
    } catch (err: any) {
      if (isOversizedImageError(err)) {
        setFormThumbnailUrl('');
        setThumbnailPreviewUrl('');
        setThumbnailFile(null);
        setFormError(OVERSIZED_IMAGE_ERROR_MESSAGE);
        if (addToast) addToast('error', OVERSIZED_IMAGE_ERROR_MESSAGE);
      } else {
        console.error('Thumbnail upload failed, trying fallback:', err);
        try {
          const fallbackUrl = await ensurePermanentImageUrl(file, uploadOptions);
          if (!fallbackUrl || fallbackUrl.startsWith('blob:') || fallbackUrl.startsWith('data:')) {
            throw new Error('تعذر الحصول على رابط دائم لصورة الغلاف.');
          }
          setFormThumbnailUrl(fallbackUrl);
          setThumbnailPreviewUrl(fallbackUrl);
        } catch (fallbackErr: any) {
          setFormThumbnailUrl('');
          setThumbnailPreviewUrl('');
          setThumbnailFile(null);
          const msg = isOversizedImageError(fallbackErr)
            ? OVERSIZED_IMAGE_ERROR_MESSAGE
            : fallbackErr?.message || 'فشل رفع صورة غلاف الفيديو، يرجى المحاولة مرة أخرى.';
          setFormError(msg);
          if (addToast) addToast('error', msg);
        }
      }
    } finally {
      try {
        URL.revokeObjectURL(localPreview);
      } catch {}
      setIsUploadingThumbnail(false);
      if (e.target) {
        e.target.value = '';
      }
    }
  };

  const handleRemoveThumbnail = () => {
    setFormThumbnailUrl('');
    setThumbnailPreviewUrl('');
    setThumbnailFile(null);
    setThumbnailFilename('');
    if (thumbnailInputRef.current) {
      thumbnailInputRef.current.value = '';
    }
  };

  // Inspect file on client to auto-detect portrait dimensions
  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadedFile(file);
    setFormOriginalFilename(file.name);
    setFormError(null);
    setIsUploading(true);
    setUploadProgress(0);

    // Client-side aspect ratio probe
    try {
      const tempVideo = document.createElement('video');
      tempVideo.src = URL.createObjectURL(file);
      tempVideo.onloadedmetadata = () => {
        if (tempVideo.videoHeight > tempVideo.videoWidth) {
          setFormAspectRatio('portrait');
          setDetectedNotice('✨ تم اكتشاف فيديو مصور بالهاتف عمودياً (Portrait) - سيتم تفعيل نمط Shorts 9:16 تلقائياً.');
        } else {
          setFormAspectRatio('landscape');
          setDetectedNotice('✨ تم اكتشاف فيديو أفقي عريض (Landscape 16:9).');
        }
        URL.revokeObjectURL(tempVideo.src);
      };
    } catch {
      // Ignored if probe fails
    }

    try {
      const res = await uploadTutorialVideoFile(file, (percent) => {
        setUploadProgress(percent);
      });

      setFormVideoUrl(res.streamUrl);
      if (!formTitle.trim()) {
        const cleanName = file.name.replace(/\.[^/.]+$/, '').replace(/[_-]/g, ' ');
        setFormTitle(cleanName);
      }
      if (addToast) {
        addToast('success', 'تم رفع ملف الفيديو بنجاح وجاهز للحفظ الدائم.');
      }
    } catch (err: any) {
      console.error('Upload failed:', err);
      setFormError(err?.message || 'فشل رفع ملف الفيديو، يرجى المحاولة مرة أخرى.');
      if (addToast) {
        addToast('error', err?.message || 'فشل رفع ملف الفيديو.');
      }
    } finally {
      setIsUploading(false);
    }
  };

  // Confirm Add or Edit inside modal, persist to database, and highlight «حفظ التعديلات» in section UI
  const handleSaveTutorial = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setFormError(null);

    if (isUploading || isUploadingThumbnail) {
      const msg = 'يرجى الانتظار حتى يكتمل رفع ملف الفيديو أو الغلاف إلى خدمة التخزين الدائم.';
      setFormError(msg);
      if (addToast) addToast('warning', msg);
      return;
    }

    const cleanTitle = formTitle.trim();
    if (!cleanTitle) {
      const msg = 'حقل عنوان الفيديو إلزامي ولا يمكن تركه فارغاً.';
      setFormError(msg);
      if (addToast) addToast('error', msg);
      return;
    }

    const cleanUrl = formVideoUrl.trim();
    if (!cleanUrl) {
      const msg =
        formSourceType === 'url'
          ? 'يرجى إدخال رابط الفيديو (يوتيوب أو رابط مباشر).'
          : 'يرجى رفع ملف الفيديو من المعرض أولاً.';
      setFormError(msg);
      if (addToast) addToast('error', msg);
      return;
    }

    setIsSaving(true);
    try {
      // Determine final aspect ratio automatically when set to auto
      let resolvedRatio: 'portrait' | 'landscape' | 'auto' = formAspectRatio;
      if (resolvedRatio === 'auto') {
        const probed = await probeVideoUrlOrientation(cleanUrl);
        if (probed) {
          resolvedRatio = probed;
        } else if (isVerticalVideoUrl(cleanUrl)) {
          resolvedRatio = 'portrait';
        } else {
          resolvedRatio = parseVideoUrl(cleanUrl).platform === 'direct' ? 'auto' : 'landscape';
        }
      }

      const uploadOptions = getThumbnailUploadOptions(editingTutorial?.id || `tut-${Date.now()}`);
      let finalThumbnailUrl = formThumbnailUrl.trim();
      if (thumbnailFile && (!finalThumbnailUrl || finalThumbnailUrl.startsWith('blob:') || finalThumbnailUrl.startsWith('data:'))) {
        finalThumbnailUrl = await ensurePermanentImageUrl(thumbnailFile, uploadOptions);
      } else if (
        finalThumbnailUrl &&
        (finalThumbnailUrl.startsWith('data:') || finalThumbnailUrl.startsWith('blob:'))
      ) {
        finalThumbnailUrl = await ensurePermanentImageUrl(finalThumbnailUrl, uploadOptions);
      }
      if (finalThumbnailUrl && (finalThumbnailUrl.startsWith('blob:') || finalThumbnailUrl.startsWith('data:'))) {
        throw new Error('تعذر تحويل صورة غلاف الفيديو إلى رابط دائم. يرجى إعادة رفع صورة الغلاف.');
      }

      if (editingTutorial) {
        const updated = await updateTutorialVideo(
          editingTutorial.id,
          {
            title: cleanTitle,
            description: formDescription.trim(),
            sourceType: formSourceType,
            videoUrl: cleanUrl,
            originalFilename: formOriginalFilename || undefined,
            duration: formDuration.trim() || undefined,
            thumbnailUrl: finalThumbnailUrl,
            aspectRatio: resolvedRatio,
          },
          activeTenantId,
          activeMasterSession
        );

        // Strictly update in-place without creating a duplicate & clear any previous broken-image state
        setFailedThumbnailUrls((prev) => {
          if (!prev[updated.id] && !prev[editingTutorial.id]) return prev;
          const next = { ...prev };
          delete next[updated.id];
          delete next[editingTutorial.id];
          return next;
        });
        setTutorials((prev) => {
          const mapped = prev.map((t) => (t.id === editingTutorial.id || t.id === updated.id ? updated : t));
          const seen = new Set<string>();
          return mapped.filter((item) => {
            if (seen.has(item.id)) return false;
            seen.add(item.id);
            return true;
          });
        });
        setPlayingVideoIds((prev) => ({ ...prev, [updated.id]: false }));
        setIsAddModalOpen(false);
        setEditingTutorial(null);
        setHasPendingChanges(false);
        setLastVerifiedAt(new Date().toISOString());
        setSaveSuccessBanner('تم حفظ تعديلات الفيديو وصورة الغلاف بشكل دائم في قاعدة البيانات.');
        if (addToast) {
          addToast('success', 'تم حفظ تعديلات الفيديو وصورة الغلاف بنجاح.');
        }
      } else {
        const created = await createTutorialVideo(
          {
            title: cleanTitle,
            description: formDescription.trim(),
            sourceType: formSourceType,
            videoUrl: cleanUrl,
            originalFilename: formOriginalFilename || undefined,
            duration: formDuration.trim() || undefined,
            thumbnailUrl: finalThumbnailUrl || undefined,
            fileSize: uploadedFile?.size,
            addedBy: activeMasterSession?.fullName || (isSuperAdmin ? 'الأدمن الرئيسي' : 'إدارة الجمعية'),
            aspectRatio: resolvedRatio,
          },
          activeTenantId,
          activeMasterSession
        );

        setFailedThumbnailUrls((prev) => {
          if (!prev[created.id]) return prev;
          const next = { ...prev };
          delete next[created.id];
          return next;
        });
        setTutorials((prev) => [created, ...prev.filter((t) => t.id !== created.id)]);
        setPlayingVideoIds((prev) => ({ ...prev, [created.id]: false }));
        setIsAddModalOpen(false);
        setHasPendingChanges(false);
        setLastVerifiedAt(new Date().toISOString());
        setSaveSuccessBanner('تمت إضافة الفيديو وصورة الغلاف وحفظهما بشكل دائم في قاعدة البيانات.');
        if (addToast) {
          addToast('success', 'تمت إضافة الفيديو وصورة الغلاف وحفظهما بنجاح.');
        }
      }
    } catch (err: any) {
      console.error('Save failed:', err);
      const errorMsg = err?.message || 'حدث خطأ أثناء حفظ الفيديو في قاعدة البيانات.';
      setFormError(errorMsg);
      if (addToast) {
        addToast('error', errorMsg);
      }
    } finally {
      setIsSaving(false);
    }
  };

  // Delete
  const confirmDeleteTutorial = async () => {
    if (!deletingTutorial) return;
    try {
      await deleteTutorialVideo(deletingTutorial.id, activeTenantId, activeMasterSession);
      setTutorials((prev) => prev.filter((t) => t.id !== deletingTutorial.id));
      setHasPendingChanges(true);
      if (addToast) {
        addToast('success', `تم حذف فيديو «${deletingTutorial.title}». اضغط «حفظ التعديلات» لتأكيد حفظ القائمة.`);
      }
    } catch (err: any) {
      console.error('Delete failed:', err);
      if (addToast) {
        addToast('error', err?.message || 'فشل حذف الفيديو من الخادم.');
      }
    } finally {
      setDeletingTutorial(null);
    }
  };

  // Reorder tutorial videos up or down
  const handleMoveVideo = async (index: number, direction: 'up' | 'down') => {
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= tutorials.length) return;

    const updated = [...tutorials];
    const temp = updated[index];
    updated[index] = updated[targetIndex];
    updated[targetIndex] = temp;

    setTutorials(updated);
    setHasPendingChanges(true);

    try {
      setIsReordering(true);
      const orderedIds = updated.map((t) => t.id);
      await reorderTutorialVideos(orderedIds, activeTenantId, activeMasterSession);
      if (addToast) {
        addToast('info', 'تم تغيير ترتيب الفيديو. اضغط «حفظ التعديلات» لتثبيت الترتيب الجديد.');
      }
    } catch (err: any) {
      console.error('Reorder failed:', err);
      if (addToast) {
        addToast('error', 'فشل حفظ الترتيب الجديد على الخادم.');
      }
    } finally {
      setIsReordering(false);
    }
  };

  // Filtered list (defensively guarded against malformed entries)
  const filteredTutorials = (Array.isArray(tutorials) ? tutorials : []).filter((tut) => {
    if (!tut || typeof tut !== 'object') return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    const safeTitle = typeof tut.title === 'string' ? tut.title.toLowerCase() : '';
    const safeDesc = typeof tut.description === 'string' ? tut.description.toLowerCase() : '';
    return safeTitle.includes(q) || safeDesc.includes(q);
  });

  const isWatchVideosSection = isMainPortalWatchScope(activeTenantId) || isMainPortalSection;
  const displayTitle =
    customTitle ||
    (isWatchVideosSection ? tr('شاهد شرح بالفيديو كيفية استخدام المنصة', activeLang) : tr('تعلم كيفية استخدام المنصة', activeLang));

  return (
    <div
      id="platform-tutorials-section-root"
      dir={dir}
      className={isMainPortalSection ? 'space-y-6 p-3 sm:p-5 rounded-3xl transition-colors duration-300' : 'space-y-6 pb-20'}
      style={
        isMainPortalSection && isWatchVideosSection
          ? { backgroundColor: watchColors.outerSectionBgColor || '#f8fafc' }
          : undefined
      }
    >
      {/* Top Header Card */}
      <div
        className={
          isWatchVideosSection
            ? 'text-white p-6 sm:p-8 rounded-3xl shadow-xl relative overflow-hidden transition-all duration-300'
            : 'bg-gradient-to-br from-indigo-900 via-slate-900 to-indigo-950 text-white p-6 sm:p-8 rounded-3xl shadow-xl border border-indigo-500/30 relative overflow-hidden'
        }
        style={
          isWatchVideosSection
            ? {
                background: `linear-gradient(135deg, ${watchColors.cardBgColor || '#022c22'} 0%, ${watchColors.cardSecondaryBgColor || '#042f2e'} 100%)`,
                border: `2px solid ${watchColors.cardBorderColor || '#10b981'}`,
              }
            : undefined
        }
      >
        {isWatchVideosSection && watchColors.coverImageUrl && watchColors.coverImageUrl.trim() !== '' && (
          <div className="absolute inset-0 z-0 pointer-events-none">
            <img
              src={watchColors.coverImageUrl}
              alt={tr('شاهد شرح بالفيديو كيفية استخدام المنصة', activeLang)}
              className="w-full h-full object-cover"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = 'none';
              }}
            />
            <div
              className="absolute inset-0"
              style={{
                background: `linear-gradient(90deg, ${hexToRgba(
                  watchColors.cardBgColor || '#022c22',
                  Math.min(0.98, ((watchColors.coverOverlayOpacity ?? 80) + 12) / 100)
                )} 0%, ${hexToRgba(
                  watchColors.cardSecondaryBgColor || '#042f2e',
                  (watchColors.coverOverlayOpacity ?? 80) / 100
                )} 55%, ${hexToRgba(
                  watchColors.cardBgColor || '#022c22',
                  Math.max(0.25, ((watchColors.coverOverlayOpacity ?? 80) - 15) / 100)
                )} 100%)`,
              }}
            />
          </div>
        )}

        {!isWatchVideosSection && (
          <>
            <div className="absolute top-0 end-0 w-96 h-96 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
            <div className="absolute bottom-0 start-0 w-80 h-80 bg-blue-500/10 rounded-full blur-3xl pointer-events-none" />
          </>
        )}

        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <div className="flex items-center gap-3 flex-wrap">
              {onBack && (
                <button
                  type="button"
                  id="back-to-sections-list-btn"
                  onClick={onBack}
                  className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/20 text-white font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <ArrowRight className={`w-4 h-4 ${activeLang === 'ar' ? '' : 'rotate-180'}`} />
                  <span>{isMainPortalSection ? tr('إغلاق والرجوع', activeLang) : tr('العودة لقائمة الأقسام', activeLang)}</span>
                </button>
              )}
              <div
                className={
                  isWatchVideosSection
                    ? 'inline-flex items-center gap-2 px-3.5 py-1 rounded-full text-xs font-bold transition-colors'
                    : 'inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-indigo-500/20 border border-indigo-400/40 text-indigo-300 text-xs font-bold'
                }
                style={
                  isWatchVideosSection
                    ? {
                        backgroundColor: watchColors.badgeBgColor || '#064e3b',
                        color: watchColors.badgeTextColor || '#a7f3d0',
                        border: `1px solid ${watchColors.cardBorderColor || '#10b981'}`,
                      }
                    : undefined
                }
              >
                <GraduationCap
                  className={isWatchVideosSection ? 'w-4 h-4' : 'w-4 h-4 text-indigo-400'}
                  style={isWatchVideosSection ? { color: watchColors.interactiveAccentColor || '#ff6b00' } : undefined}
                />
                <span>{tr('فيديوهات الشرح والتدريب المباشر', activeLang)}</span>
              </div>
            </div>
            <h2
              className="text-2xl sm:text-3xl font-black tracking-tight flex items-center gap-3 flex-wrap keep-white"
              style={
                isWatchVideosSection
                  ? {
                      color: watchColors.mainTitleColor || '#ffffff',
                    }
                  : { color: '#ffffff' }
              }
            >
              <span
                style={
                  isWatchVideosSection &&
                  watchColors.titleBgColor &&
                  watchColors.titleBgColor !== 'transparent'
                    ? {
                        backgroundColor: watchColors.titleBgColor,
                        color: watchColors.mainTitleColor || '#ffffff',
                        padding: '0.2rem 0.75rem',
                        borderRadius: '0.75rem',
                      }
                    : { color: isWatchVideosSection ? watchColors.mainTitleColor || '#ffffff' : '#ffffff' }
                }
              >
                {displayTitle}
              </span>
              <span
                className={
                  isWatchVideosSection
                    ? 'text-xs font-black px-3 py-1 rounded-full shadow-sm'
                    : 'text-xs font-bold px-2.5 py-1 rounded-full bg-indigo-500/30 border border-indigo-400/30 text-indigo-200'
                }
                style={
                  isWatchVideosSection
                    ? {
                        backgroundColor: watchColors.interactiveAccentColor || '#ff6b00',
                        color: '#ffffff',
                        border: `1px solid ${watchColors.interactiveAccentColor || '#ff6b00'}`,
                      }
                    : undefined
                }
              >
                {tutorials.length} {tr('فيديو', activeLang)}
              </span>
            </h2>
            <p
              className={isWatchVideosSection ? 'text-sm leading-relaxed' : 'text-sm text-slate-300 leading-relaxed'}
              style={isWatchVideosSection ? { color: watchColors.subtitleColor || '#ecfdf5' } : undefined}
            >
              {customSubtitle ||
                (canManageVideos
                  ? tr('دليل مرئي شامل وفيديوهات مسجلة لشرح جميع وظائف وأقسام المنصة خطوة بخطوة. يمكنك إضافة الفيديوهات عبر الروابط، إدخال عنوان كل فيديو، ورفع صورة غلاف مخصصة لكل فيديو مع حفظ التعديلات بشكل دائم.', activeLang)
                  : tr('دليل مرئي شامل وفيديوهات مسجلة لشرح جميع وظائف وأقسام المنصة خطوة بخطوة، بنمط Shorts عمودي على الهواتف الذكية وجودة بث أصلية.', activeLang))}
            </p>
            <div
              className={`text-xs ${
                isWatchVideosSection ? '' : 'text-indigo-200/80'
              } font-medium flex items-center gap-2 pt-1`}
              style={isWatchVideosSection ? { color: watchColors.helperTextColor || '#a7f3d0' } : undefined}
            >
              <span
                className={`inline-block w-2 h-2 rounded-full ${
                  canManageVideos
                    ? 'bg-emerald-400 animate-pulse'
                    : isWatchVideosSection
                    ? ''
                    : 'bg-blue-400'
                }`}
                style={
                  !canManageVideos && isWatchVideosSection
                    ? { backgroundColor: watchColors.interactiveAccentColor || '#ff6b00' }
                    : undefined
                }
              />
              <span>
                {canManageVideos
                  ? tr('نطاق الإدارة: الإدارة العامة للمنصة (حفظ دائم في قاعدة البيانات والواجهة الرئيسية)', activeLang)
                  : `${tr('شروحات رسمية معتمدة من الإدارة العامة للمنصة 🛡️', activeLang)} • ${tenantName}`}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              id="refresh-tutorials-btn"
              onClick={() => {
                setIsLoading(true);
                fetchTutorialVideos(activeTenantId).then((data) => {
                  setTutorials(data);
                  setIsLoading(false);
                  if (addToast) addToast('info', tr('تم تحديث قائمة الفيديوهات بنجاح', activeLang));
                });
              }}
              disabled={isLoading || isSavingAll}
              className="px-4 py-3 rounded-2xl bg-white/10 hover:bg-white/15 border border-white/20 text-white font-bold text-xs sm:text-sm flex items-center gap-2 transition-all cursor-pointer"
              title={tr('تحديث', activeLang)}
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">{tr('تحديث', activeLang)}</span>
            </button>

            {canManageVideos ? (
              <>
                <button
                  type="button"
                  id="add-new-tutorial-video-btn"
                  onClick={openAddModal}
                  disabled={isSavingAll}
                  className={
                    isWatchVideosSection
                      ? 'px-5 py-3 rounded-2xl font-black text-xs sm:text-sm flex items-center gap-2 shadow-lg transition-all transform hover:-translate-y-0.5 cursor-pointer'
                      : 'px-5 py-3 rounded-2xl bg-gradient-to-r from-indigo-500 to-blue-600 hover:from-indigo-600 hover:to-blue-700 text-white font-black text-xs sm:text-sm flex items-center gap-2 shadow-lg shadow-indigo-600/30 hover:shadow-indigo-600/50 transition-all transform hover:-translate-y-0.5 cursor-pointer'
                  }
                  style={
                    isWatchVideosSection
                      ? {
                          backgroundColor: watchColors.interactiveAccentColor || '#ff6b00',
                          color: '#ffffff',
                        }
                      : undefined
                  }
                >
                  <Plus className="w-5 h-5" />
                  <span>{tr('إضافة فيديو جديد', activeLang)}</span>
                </button>

                <button
                  type="button"
                  id="save-all-tutorials-modifications-btn"
                  onClick={handleSaveAllModifications}
                  disabled={isSavingAll || isLoading}
                  className={`px-6 py-3 rounded-2xl font-black text-xs sm:text-sm flex items-center gap-2.5 shadow-xl transition-all transform hover:-translate-y-0.5 cursor-pointer ${
                    hasPendingChanges || hasPendingColorChanges || (inlineTitle.trim() && inlineVideoUrl.trim())
                      ? 'bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 text-white ring-2 ring-emerald-300 shadow-emerald-500/40 animate-pulse'
                      : 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white border border-emerald-400/40 shadow-emerald-600/30'
                  }`}
                >
                  {isSavingAll ? (
                    <>
                      <RefreshCw className="w-5 h-5 animate-spin" />
                      <span>{tr('جاري حفظ التعديلات...', activeLang)}</span>
                    </>
                  ) : (
                    <>
                      <Save className="w-5 h-5" />
                      <span>{tr('حفظ التعديلات', activeLang)}</span>
                    </>
                  )}
                </button>
              </>
            ) : (
              <div
                className="px-4 py-2.5 rounded-2xl bg-white/10 border border-white/15 text-xs font-bold flex items-center gap-2"
                style={
                  isWatchVideosSection
                    ? {
                        backgroundColor: watchColors.badgeBgColor || '#064e3b',
                        color: watchColors.badgeTextColor || '#a7f3d0',
                        borderColor: watchColors.cardBorderColor || '#10b981',
                      }
                    : { color: '#e2e8f0' }
                }
              >
                <Video
                  className="w-4 h-4"
                  style={{ color: isWatchVideosSection ? watchColors.interactiveAccentColor || '#ff6b00' : '#a5b4fc' }}
                />
                <span>{tr('محتوى معتمد للمشاهدة والتدريب', activeLang)}</span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Firebase Auth Verification Banner for Super Admin Cloud Storage & Firestore Persistence */}
      {canManageVideos && (
        <FirebaseAdminSyncBanner
          highlightPrompt={highlightFirebaseAuth}
          onAuthenticated={() => {
            setHighlightFirebaseAuth(false);
            if (addToast) {
              addToast('success', 'تم توثيق حساب Firebase بنجاح. جميع الصور والفيديوهات تُحفظ الآن سحابياً بشكل دائم.');
            }
          }}
        />
      )}

      {/* Save Success / Error / Pending Verification Banners */}
      {saveSuccessBanner && (
        <div
          id="tutorials-save-success-banner"
          className="p-4 sm:p-5 rounded-2xl bg-emerald-50 border-2 border-emerald-300 text-emerald-900 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-md animate-fade-in"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              <h4 className="font-black text-sm sm:text-base text-emerald-950">
                {saveSuccessBanner}
              </h4>
              <p className="text-xs text-emerald-800 mt-0.5">
                تمت كتابة جميع التعديلات في قاعدة البيانات الدائمة وإعادة قراءتها للتحقق من حفظ أحدث نسخة بنجاح.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSaveSuccessBanner(null)}
            className="px-3 py-1.5 rounded-xl bg-emerald-100 hover:bg-emerald-200 text-emerald-800 text-xs font-bold cursor-pointer self-end sm:self-center"
          >
            إغلاق
          </button>
        </div>
      )}

      {saveErrorBanner && (
        <div
          id="tutorials-save-error-banner"
          className="p-4 sm:p-5 rounded-2xl bg-rose-50 border-2 border-rose-300 text-rose-900 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-md animate-fade-in"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-600 text-white flex items-center justify-center shrink-0 shadow-sm">
              <AlertCircle className="w-6 h-6" />
            </div>
            <div>
              <h4 className="font-black text-sm sm:text-base text-rose-950">
                تنبيه أثناء الحفظ
              </h4>
              <p className="text-xs text-rose-800 mt-0.5">{saveErrorBanner}</p>
            </div>
          </div>
          <div className="flex items-center gap-2 self-end sm:self-center">
            <button
              type="button"
              onClick={handleSaveAllModifications}
              className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black cursor-pointer"
            >
              إعادة المحاولة
            </button>
            <button
              type="button"
              onClick={() => setSaveErrorBanner(null)}
              className="px-3 py-2 rounded-xl bg-rose-100 hover:bg-rose-200 text-rose-800 text-xs font-bold cursor-pointer"
            >
              إغلاق
            </button>
          </div>
        </div>
      )}

      {/* ================= IN-PAGE ADD / EDIT VIDEO EDITOR CARD (Immune to mobile/iframe overlay blanking) ================= */}
      {isAddModalOpen && canManageVideos && (
        <div ref={editorCardRef} className="scroll-mt-6">
          <TutorialFormErrorBoundary
            onReset={() => {
              if (editingTutorial) {
                openEditModal(editingTutorial);
              } else {
                openAddModal();
              }
            }}
            onClose={() => {
              setIsAddModalOpen(false);
              setEditingTutorial(null);
            }}
          >
            <div
              id="tutorial-add-edit-modal-dialog"
              role="region"
              aria-labelledby="tutorial-modal-title"
              className="bg-white w-full rounded-3xl shadow-2xl border-2 border-indigo-200 overflow-hidden"
            >
              {/* Card Header */}
              <div className="p-5 sm:p-6 bg-gradient-to-r from-indigo-900 to-slate-900 text-white flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-2xl bg-indigo-500/20 border border-indigo-400/30 text-indigo-300">
                    <Video className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 id="tutorial-modal-title" className="font-black text-base sm:text-lg text-white">
                      {editingTutorial ? tr('تعديل الفيديو', activeLang) : tr('إضافة فيديو جديد', activeLang)}
                    </h3>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    id="header-save-tutorial-btn"
                    onClick={() => handleSaveTutorial()}
                    disabled={isSaving || isUploading || isUploadingThumbnail}
                    className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-black text-xs shadow-md transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {isSaving || isUploadingThumbnail ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    )}
                    <span>{tr('تأكيد التعديل', activeLang)}</span>
                  </button>
                  <button
                    type="button"
                    id="close-tutorial-modal-btn"
                    onClick={() => {
                      setIsAddModalOpen(false);
                      setEditingTutorial(null);
                    }}
                    disabled={isSaving || isUploading || isUploadingThumbnail}
                    className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer disabled:opacity-50"
                    title={tr('إغلاق', activeLang)}
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {/* Normal-flow Form Body + Footer */}
              <form onSubmit={handleSaveTutorial} className="w-full">
                <div className="p-5 sm:p-6 space-y-5">
                  {formError && (
                    <div
                      id="tutorial-form-error-alert"
                      className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex items-start gap-2.5"
                    >
                      <AlertCircle className="w-4 h-4 text-rose-600 mt-0.5 shrink-0" />
                      <span>{formError}</span>
                    </div>
                  )}

                  {/* 1. حقل إلزامي: عنوان الفيديو */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="tutorial-form-title-input"
                      className="block text-xs sm:text-sm font-black text-slate-800 flex items-center justify-between"
                    >
                      <span>
                        عنوان الفيديو <span className="text-rose-600 font-black">*</span>
                      </span>
                      <span className="text-[10px] text-slate-400 font-normal">حقل إلزامي</span>
                    </label>
                    <input
                      type="text"
                      id="tutorial-form-title-input"
                      value={formTitle}
                      onChange={(e) => setFormTitle(e.target.value)}
                      placeholder="مثال: شرح كيفية إضافة منخرط جديد واستخراج بطاقة الانخراط"
                      required
                      className="w-full px-4 py-3 rounded-2xl border border-slate-300 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent text-xs sm:text-sm font-bold text-slate-900 transition-all placeholder:text-slate-400"
                    />
                  </div>

                  {/* 2. طريقة إضافة الفيديو: رابط أو رفع من المعرض */}
                  <div className="space-y-2">
                    <label className="block text-xs sm:text-sm font-black text-slate-800">
                      طريقة إضافة الفيديو <span className="text-rose-600 font-black">*</span>
                    </label>
                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => setFormSourceType('url')}
                        className={`p-3.5 rounded-2xl border-2 font-bold text-xs sm:text-sm flex flex-col items-center justify-center gap-2 transition-all cursor-pointer ${
                          formSourceType === 'url'
                            ? 'border-indigo-600 bg-indigo-50/70 text-indigo-950 shadow-xs'
                            : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600'
                        }`}
                      >
                        <LinkIcon className={`w-5 h-5 ${formSourceType === 'url' ? 'text-indigo-600' : 'text-slate-500'}`} />
                        <span>عبر رابط الفيديو (يوتيوب أو رابط مباشر)</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setFormSourceType('upload')}
                        className={`p-3.5 rounded-2xl border-2 font-bold text-xs sm:text-sm flex flex-col items-center justify-center gap-2 transition-all cursor-pointer ${
                          formSourceType === 'upload'
                            ? 'border-indigo-600 bg-indigo-50/70 text-indigo-950 shadow-xs'
                            : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600'
                        }`}
                      >
                        <UploadCloud className={`w-5 h-5 ${formSourceType === 'upload' ? 'text-indigo-600' : 'text-slate-500'}`} />
                        <span>رفع من معرض الهاتف أو الجهاز</span>
                      </button>
                    </div>
                  </div>

                  {/* 3. محتوى المصدر المختار */}
                  {formSourceType === 'url' ? (
                    <div className="space-y-1.5 p-4 rounded-2xl bg-indigo-50/40 border border-indigo-100">
                      <label htmlFor="tutorial-form-url-input" className="block text-xs font-bold text-slate-700">
                        رابط الفيديو (URL) <span className="text-rose-600 font-black">*</span>
                      </label>
                      <VideoUrlInput
                        id="tutorial-form-url-input"
                        value={formVideoUrl}
                        onValueChange={(val) => {
                          setFormVideoUrl(val);
                          if (isVerticalVideoUrl(val)) {
                            setFormAspectRatio('portrait');
                            setDetectedNotice('✨ تم اكتشاف رابط فيديو عمودي (Shorts 9:16).');
                          }
                        }}
                        placeholder="https://www.youtube.com/shorts/... أو https://www.youtube.com/watch?v=... أو رابط مباشر .mp4"
                        className="w-full px-4 py-2.5 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs font-mono text-slate-800 ltr"
                      />
                      <p className="text-[11px] text-slate-500 leading-relaxed mt-1">
                        يدعم روابط يوتيوب (YouTube)، شورتس (Shorts 9:16)، فيميو (Vimeo)، أو أي رابط فيديو مباشر بصيغة MP4/WebM.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3 p-4 rounded-2xl bg-indigo-50/40 border border-indigo-100">
                      <label className="block text-xs font-bold text-slate-700">
                        ملف الفيديو من الهاتف أو الجهاز <span className="text-rose-600 font-black">*</span>
                      </label>

                      <input
                        type="file"
                        ref={fileInputRef}
                        accept="video/*"
                        onChange={handleFileSelected}
                        className="hidden"
                      />

                      <div
                        onClick={() => !isUploading && fileInputRef.current?.click()}
                        className={`p-6 rounded-2xl border-2 border-dashed transition-all flex flex-col items-center justify-center gap-3 cursor-pointer text-center ${
                          isUploading
                            ? 'border-indigo-400 bg-indigo-50/80 cursor-wait'
                            : formVideoUrl
                            ? 'border-emerald-400 bg-emerald-50/40'
                            : 'border-slate-300 hover:border-indigo-500 bg-white hover:bg-indigo-50/20'
                        }`}
                      >
                        {isUploading ? (
                          <div className="w-full space-y-2">
                            <RefreshCw className="w-8 h-8 text-indigo-600 animate-spin mx-auto" />
                            <p className="text-xs font-bold text-indigo-900">
                              جاري رفع الفيديو إلى التخزين الدائم... ({uploadProgress}%)
                            </p>
                            <div className="w-full bg-slate-200 h-2 rounded-full overflow-hidden max-w-xs mx-auto">
                              <div
                                className="bg-indigo-600 h-full transition-all duration-300 rounded-full"
                                style={{ width: `${uploadProgress}%` }}
                              />
                            </div>
                          </div>
                        ) : formVideoUrl ? (
                          <div className="space-y-1">
                            <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
                            <p className="text-xs font-bold text-emerald-900">
                              تم تجهيز الفيديو بنجاح!
                            </p>
                            <p className="text-[11px] text-slate-500 font-mono">
                              {formOriginalFilename || 'video-file.mp4'}
                            </p>
                            <span className="text-[10px] text-indigo-600 font-bold underline block pt-1">
                              اضغط لتغيير الملف أو اختيار فيديو آخر
                            </span>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <UploadCloud className="w-8 h-8 text-indigo-600 mx-auto" />
                            <p className="text-xs font-bold text-slate-800">
                              اضغط هنا لاختيار فيديو من معرض هاتفك أو حاسوبك
                            </p>
                            <p className="text-[11px] text-slate-400">
                              يدعم الفيديوهات المصورة عمودياً بالهاتف (Shorts 9:16) أو الأفقية (16:9) بصيغ MP4, MOV, WebM
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* 3b. حقل صورة غلاف الفيديو (رفع ملف أو إدخال رابط) */}
                  <div className="space-y-2.5 p-4 rounded-2xl bg-indigo-50/30 border border-indigo-200/80">
                    <label className="block text-xs sm:text-sm font-black text-slate-800 flex items-center justify-between flex-wrap gap-2">
                      <span className="flex items-center gap-2">
                        <ImageIcon className="w-4 h-4 text-indigo-600" />
                        <span>صورة غلاف الفيديو (رفع صورة أو رابط غلاف)</span>
                      </span>
                      <span className="text-[10px] text-indigo-700 font-bold bg-indigo-100/80 px-2 py-0.5 rounded-full">
                        {thumbnailPreviewUrl || formThumbnailUrl ? 'تم تحديد صورة غلاف مخصصة ✓' : 'اختياري (يُستخدم الغلاف الافتراضي عند الترك)'}
                      </span>
                    </label>

                    <input
                      type="file"
                      id="tutorial-form-thumbnail-input"
                      ref={thumbnailInputRef}
                      accept="image/*"
                      onChange={(e) => {
                        setFailedFormThumbPreview(false);
                        handleThumbnailSelected(e);
                      }}
                      className="hidden"
                    />

                    {/* Direct URL input for cover image */}
                    <div className="space-y-1">
                      <label htmlFor="tutorial-form-thumbnail-url-input" className="block text-[11px] font-bold text-slate-600">
                        رابط صورة الغلاف (اختياري - أو ارفع صورة من جهازك أدناه):
                      </label>
                      <input
                        type="text"
                        id="tutorial-form-thumbnail-url-input"
                        value={formThumbnailUrl}
                        onChange={(e) => {
                          const val = e.target.value;
                          setFormThumbnailUrl(val);
                          setThumbnailPreviewUrl(val);
                          setFailedFormThumbPreview(false);
                        }}
                        placeholder="/api/images/... أو https://..."
                        className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs font-mono text-slate-800 ltr"
                      />
                    </div>

                    {isValidPreviewImageUrl(thumbnailPreviewUrl || formThumbnailUrl) && !failedFormThumbPreview ? (
                      <div className="space-y-3 bg-white p-3.5 rounded-2xl border border-indigo-200 shadow-xs">
                        <div className="relative w-full aspect-video max-h-48 rounded-xl overflow-hidden bg-slate-900 border border-slate-200 flex items-center justify-center group/thumb">
                          <img
                            id="tutorial-form-thumbnail-preview"
                            src={(thumbnailPreviewUrl || formThumbnailUrl).trim()}
                            alt="معاينة صورة غلاف الفيديو"
                            className="w-full h-full object-cover"
                            onError={() => setFailedFormThumbPreview(true)}
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-black/30 pointer-events-none" />
                          <div className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-full bg-emerald-600/95 text-white text-[10px] font-black flex items-center gap-1 shadow-sm">
                            <CheckCircle2 className="w-3 h-3" />
                            <span>معاينة غلاف الفيديو قبل الحفظ</span>
                          </div>
                          {isUploadingThumbnail && (
                            <div className="absolute inset-0 bg-slate-900/70 backdrop-blur-xs flex flex-col items-center justify-center gap-2 text-white">
                              <RefreshCw className="w-6 h-6 animate-spin text-indigo-400" />
                              <span className="text-xs font-bold">جاري حفظ صورة الغلاف بشكل دائم...</span>
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="text-[11px] text-slate-600 font-medium truncate max-w-[220px]">
                            {thumbnailFilename ? (
                              <span className="font-mono text-slate-700">{thumbnailFilename}</span>
                            ) : (
                              <span>صورة غلاف مرفوعة ومعتمدة</span>
                            )}
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              id="change-tutorial-thumbnail-btn"
                              disabled={isUploadingThumbnail}
                              onClick={() => thumbnailInputRef.current?.click()}
                              className="px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                            >
                              <UploadCloud className="w-3.5 h-3.5" />
                              <span>تغيير / استبدال الغلاف</span>
                            </button>

                            <button
                              type="button"
                              id="remove-tutorial-thumbnail-btn"
                              disabled={isUploadingThumbnail}
                              onClick={() => {
                                setFailedFormThumbPreview(false);
                                handleRemoveThumbnail();
                              }}
                              className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>إزالة الغلاف</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div
                        id="tutorial-form-thumbnail-dropzone"
                        onClick={() => !isUploadingThumbnail && thumbnailInputRef.current?.click()}
                        className={`p-4 rounded-2xl border-2 border-dashed transition-all flex flex-col items-center justify-center gap-2 cursor-pointer text-center ${
                          isUploadingThumbnail
                            ? 'border-indigo-400 bg-indigo-50/80 cursor-wait'
                            : 'border-indigo-200 hover:border-indigo-500 bg-white hover:bg-indigo-50/40'
                        }`}
                      >
                        {isUploadingThumbnail ? (
                          <div className="space-y-1.5">
                            <RefreshCw className="w-7 h-7 text-indigo-600 animate-spin mx-auto" />
                            <p className="text-xs font-bold text-indigo-900">جاري رفع ومعاينة صورة الغلاف...</p>
                          </div>
                        ) : (
                          <>
                            <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center border border-indigo-100">
                              <ImageIcon className="w-5 h-5" />
                            </div>
                            <div className="space-y-0.5">
                              <p className="text-xs font-bold text-slate-800">
                                اضغط هنا لاختيار صورة غلاف الفيديو من جهازك ومعاينتها قبل الحفظ
                              </p>
                              <p className="text-[11px] text-slate-500">
                                تظهر هذه الصورة كغلاف للفيديو قبل تشغيله (يدعم PNG, JPG, WEBP).
                              </p>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {/* 4. تنسيق وأبعاد العرض (Orientation & Aspect Ratio) */}
                  <div className="space-y-2 p-4 rounded-2xl bg-slate-50 border border-slate-200">
                    <label className="block text-xs font-black text-slate-800 flex items-center justify-between">
                      <span>تنسيق وأبعاد العرض على الشاشات</span>
                      <span className="text-[10px] text-slate-500">مخصص للهواتف والحواسيب</span>
                    </label>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <button
                        type="button"
                        onClick={() => setFormAspectRatio('auto')}
                        className={`p-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                          formAspectRatio === 'auto'
                            ? 'border-indigo-600 bg-indigo-600 text-white shadow-xs'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>تلقائي (اكتشاف ذكي)</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setFormAspectRatio('portrait')}
                        className={`p-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                          formAspectRatio === 'portrait'
                            ? 'border-emerald-600 bg-emerald-600 text-white shadow-xs'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <Smartphone className="w-3.5 h-3.5" />
                        <span>عمودي للهاتف (Shorts 9:16)</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setFormAspectRatio('landscape')}
                        className={`p-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                          formAspectRatio === 'landscape'
                            ? 'border-indigo-600 bg-indigo-600 text-white shadow-xs'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <Monitor className="w-3.5 h-3.5" />
                        <span>شاشة عريضة (16:9)</span>
                      </button>
                    </div>

                    {detectedNotice && (
                      <p className="text-[11px] text-emerald-700 font-bold pt-1 flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>{detectedNotice}</span>
                      </p>
                    )}
                  </div>

                  {/* 5. وصف أو ملاحظات الفيديو (اختياري) */}
                  <div className="space-y-1.5">
                    <label htmlFor="tutorial-form-description-input" className="block text-xs font-bold text-slate-700">
                      وصف الفيديو ومحاوره (اختياري)
                    </label>
                    <textarea
                      id="tutorial-form-description-input"
                      rows={3}
                      value={formDescription}
                      onChange={(e) => setFormDescription(e.target.value)}
                      placeholder="اكتب نبذة موجزة عما يتضمنه هذا الفيديو التعليمي لمساعدة المشاهدين..."
                      className="w-full px-4 py-2.5 rounded-2xl border border-slate-300 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs sm:text-sm text-slate-900 transition-all placeholder:text-slate-400"
                    />
                  </div>

                  {/* 6. مدة الفيديو التقريبية (اختياري) */}
                  <div className="space-y-1.5">
                    <label htmlFor="tutorial-form-duration-input" className="block text-xs font-bold text-slate-700">
                      مدة الفيديو التقريبية (اختياري)
                    </label>
                    <input
                      type="text"
                      id="tutorial-form-duration-input"
                      value={formDuration}
                      onChange={(e) => setFormDuration(e.target.value)}
                      placeholder="مثال: 01:30"
                      className="w-full max-w-xs px-4 py-2 rounded-xl border border-slate-300 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs font-mono text-slate-800"
                    />
                  </div>
                </div>

                {/* Footer Actions */}
                <div className="p-4 sm:p-5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-[11px] text-slate-500 font-medium hidden sm:block">
                    بعد الضغط على «تأكيد التعديل»، اضغط على زر «حفظ التعديلات» في واجهة القسم لتأكيد الحفظ النهائي
                  </div>
                  <div className="flex items-center justify-end gap-3 w-full sm:w-auto">
                    <button
                      type="button"
                      id="cancel-tutorial-modal-btn"
                      onClick={() => {
                        setIsAddModalOpen(false);
                        setEditingTutorial(null);
                      }}
                      disabled={isSaving || isUploading || isUploadingThumbnail}
                      className="px-5 py-2.5 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 font-bold text-xs sm:text-sm transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {tr('إلغاء', activeLang)}
                    </button>
                    <button
                      type="submit"
                      id="save-tutorial-submit-btn"
                      disabled={isSaving || isUploading || isUploadingThumbnail}
                      className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-blue-600 hover:from-indigo-700 hover:to-blue-700 text-white font-black text-xs sm:text-sm shadow-md transition-all cursor-pointer flex items-center gap-2 disabled:opacity-50"
                    >
                      {isSaving || isUploadingThumbnail ? (
                        <RefreshCw className="w-4 h-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4" />
                      )}
                      <span>{tr('تأكيد التعديل', activeLang)}</span>
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </TutorialFormErrorBoundary>
        </div>
      )}

      {/* ================= COLOR SETTINGS & LIVE PREVIEW PANEL (ADMIN ONLY - شاهد شرح بالفيديو كيفية استخدام المنصة) ================= */}
      {canManageVideos && isMainPortalWatchScope(activeTenantId) && (
        <WatchVideosColorSettingsPanel
          addToast={addToast}
          onPendingChangesChange={(pending) => {
            hasPendingColorChangesRef.current = pending;
            setHasPendingColorChanges(pending);
          }}
          onColorsChange={(newColors) => {
            latestWatchColorsRef.current = newColors;
            setWatchColors(newColors);
          }}
        />
      )}

      {/* ================= DIRECT INLINE VIDEO ADDITION & COVER UPLOAD PANEL ================= */}
      {canManageVideos && (
        <div
          id="inline-video-tutorial-manager-card"
          className="bg-white rounded-3xl border border-indigo-200/90 shadow-sm overflow-hidden"
        >
          <div className="px-5 py-4 bg-gradient-to-r from-indigo-50 via-slate-50 to-indigo-50/60 border-b border-indigo-100 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs">
                <Video className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm sm:text-base font-black text-slate-900">
                  إضافة فيديو شرح جديد عبر الرابط وتخصيص الغلاف
                </h3>
                <p className="text-[11px] text-slate-500">
                  أدخل رابط الفيديو وعنوانه وارفع صورة الغلاف ثم اضغط «حفظ التعديلات» لحفظ البيانات بشكل دائم في قاعدة البيانات
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setInlineFormOpen((prev) => !prev)}
              className="px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-bold transition-colors cursor-pointer"
            >
              {inlineFormOpen ? 'طي النموذج السريع' : 'فتح نموذج الإضافة السريعة'}
            </button>
          </div>

          {inlineFormOpen && (
            <form onSubmit={handleInlineAddVideo} className="p-5 sm:p-6 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* 1. حقل لإدخال عنوان كل فيديو */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="inline-tutorial-title-input"
                    className="block text-xs font-black text-slate-800 flex items-center gap-1.5"
                  >
                    <Film className="w-3.5 h-3.5 text-indigo-600" />
                    <span>عنوان الفيديو <span className="text-rose-600">*</span></span>
                  </label>
                  <input
                    id="inline-tutorial-title-input"
                    type="text"
                    value={inlineTitle}
                    onChange={(e) => setInlineTitle(e.target.value)}
                    placeholder="أدخل عنوان الفيديو الشرحي (مثال: شرح طريقة التسجيل واستخدام المنصة)"
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs sm:text-sm font-bold text-slate-900 transition-all"
                  />
                </div>

                {/* 2. إمكانية إضافة الفيديوهات عبر الروابط */}
                <div className="space-y-1.5">
                  <label
                    htmlFor="inline-tutorial-url-input"
                    className="block text-xs font-black text-slate-800 flex items-center gap-1.5"
                  >
                    <LinkIcon className="w-3.5 h-3.5 text-indigo-600" />
                    <span>رابط الفيديو (YouTube / Shorts / Vimeo / MP4) <span className="text-rose-600">*</span></span>
                  </label>
                  <VideoUrlInput
                    id="inline-tutorial-url-input"
                    value={inlineVideoUrl}
                    onValueChange={(val) => setInlineVideoUrl(val)}
                    placeholder="https://www.youtube.com/watch?v=... أو رابط الفيديو المباشر"
                    className="w-full px-4 py-2.5 rounded-xl border border-slate-300 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs sm:text-sm font-mono text-slate-800 ltr transition-all"
                  />
                </div>
              </div>

              {/* 3. إمكانية رفع صورة غلاف لكل فيديو + زر حفظ التعديلات */}
              <div className="pt-1 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4 border-t border-slate-100">
                <div className="flex flex-wrap items-center gap-3">
                  {/* Native file picker without capture */}
                  <input
                    ref={inlineThumbnailInputRef}
                    id="inline-tutorial-cover-file-input"
                    type="file"
                    accept="image/jpeg,image/jpg,image/png,image/webp,image/*"
                    onChange={handleInlineThumbnailSelected}
                    className="hidden"
                  />

                  <button
                    type="button"
                    id="inline-upload-cover-btn"
                    disabled={isUploadingInlineThumbnail}
                    onClick={() => inlineThumbnailInputRef.current?.click()}
                    className="px-4 py-2.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 font-bold text-xs flex items-center gap-2 transition-all cursor-pointer"
                  >
                    {isUploadingInlineThumbnail ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin text-indigo-600" />
                        <span>جاري رفع صورة الغلاف...</span>
                      </>
                    ) : (
                      <>
                        <ImageIcon className="w-4 h-4 text-indigo-600" />
                        <span>رفع صورة غلاف للفيديو</span>
                      </>
                    )}
                  </button>

                  {(inlineThumbnailPreview || inlineThumbnailUrl) && (
                    <div className="flex items-center gap-2.5 bg-emerald-50/80 border border-emerald-200 px-3 py-1.5 rounded-xl">
                      <img
                        src={inlineThumbnailPreview || inlineThumbnailUrl}
                        alt="معاينة صورة الغلاف"
                        className="w-12 h-8 rounded-lg object-cover border border-emerald-300 shrink-0"
                      />
                      <span className="text-[11px] font-bold text-emerald-900 max-w-[160px] truncate">
                        {inlineThumbnailFilename || 'تم تجهيز صورة الغلاف ✓'}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setInlineThumbnailUrl('');
                          setInlineThumbnailPreview('');
                          setInlineThumbnailFilename('');
                        }}
                        className="p-1 rounded-lg hover:bg-rose-100 text-rose-600 transition-colors cursor-pointer"
                        title="إزالة صورة الغلاف"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Action Buttons: إضافة الفيديو + حفظ التعديلات */}
                <div className="flex flex-wrap items-center justify-end gap-2.5">
                  <button
                    type="submit"
                    id="inline-add-tutorial-submit-btn"
                    disabled={isSavingAll || isUploadingInlineThumbnail}
                    className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-black text-xs sm:text-sm flex items-center gap-2 shadow-sm transition-all cursor-pointer disabled:opacity-50"
                  >
                    <Plus className="w-4 h-4" />
                    <span>إضافة الفيديو</span>
                  </button>

                  <button
                    type="button"
                    id="inline-save-all-tutorials-btn"
                    onClick={handleSaveAllModifications}
                    disabled={isSavingAll || isLoading || isUploadingInlineThumbnail}
                    className="px-6 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white font-black text-xs sm:text-sm flex items-center gap-2 shadow-md transition-all cursor-pointer disabled:opacity-50"
                  >
                    {isSavingAll ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin" />
                        <span>جاري حفظ التعديلات...</span>
                      </>
                    ) : (
                      <>
                        <Save className="w-4 h-4" />
                        <span>حفظ التعديلات</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Search Bar, Filter Controls & Direct Save Action Bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4">
        <div className="relative w-full lg:w-96">
          <Search className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            id="tutorials-search-input"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={tr('ابحث في عناوين الفيديوهات أو الشروحات...', activeLang)}
            className={`w-full pe-4 ps-10 py-2.5 text-xs sm:text-sm rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 ${
              isWatchVideosSection ? 'focus:ring-emerald-600' : 'focus:ring-indigo-500'
            } focus:border-transparent transition-all`}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between lg:justify-end gap-3 w-full lg:w-auto text-xs text-slate-500 font-medium">
          <span
            className={`flex items-center gap-1.5 px-3 py-2 rounded-xl font-bold ${
              isWatchVideosSection
                ? 'bg-emerald-50 border border-emerald-200/70 text-emerald-900'
                : 'bg-slate-100 text-slate-700'
            }`}
          >
            <Film className={isWatchVideosSection ? 'w-3.5 h-3.5 text-[#ff6b00]' : 'w-3.5 h-3.5 text-indigo-600'} />
            <span>{tr('المعروض: {shown} من {total}', activeLang, { shown: filteredTutorials.length, total: tutorials.length })}</span>
          </span>

          {canManageVideos && (
            <button
              type="button"
              id="tutorials-toolbar-save-all-btn"
              onClick={handleSaveAllModifications}
              disabled={isSavingAll || isLoading}
              className={`px-5 py-2.5 rounded-xl font-black text-xs sm:text-sm flex items-center justify-center gap-2 transition-all cursor-pointer shadow-md ${
                hasPendingChanges
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white ring-2 ring-emerald-300'
                  : 'bg-emerald-600 hover:bg-emerald-700 text-white'
              }`}
            >
              {isSavingAll ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>{tr('جاري حفظ التعديلات...', activeLang)}</span>
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  <span>{tr('حفظ التعديلات', activeLang)}</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Videos List Grid */}
      {isLoading && tutorials.length === 0 ? (
        <div className="p-12 text-center bg-white rounded-3xl border border-slate-200 shadow-xs space-y-3">
          <RefreshCw className="w-8 h-8 text-indigo-600 animate-spin mx-auto" />
          <p className="text-sm font-bold text-slate-700">{tr('جاري تحميل فيديوهات الشرح والتعليم...', activeLang)}</p>
        </div>
      ) : filteredTutorials.length === 0 ? (
        <div className="p-12 text-center bg-white rounded-3xl border border-slate-200 shadow-xs space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center mx-auto">
            <Video className="w-8 h-8" />
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-black text-slate-900">
              {searchQuery ? tr('لم يتم العثور على أي فيديو يطابق بحثك', activeLang) : tr('لا توجد فيديوهات مضافة حالياً', activeLang)}
            </h3>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {searchQuery
                ? tr('جرب البحث بكلمات أخرى أو قم بإلغاء التصفية لعرض جميع الفيديوهات المتاحة.', activeLang)
                : tr('يمكنك البدء الآن بإضافة أول فيديو تعليمي لشرح وظائف المنصة عبر إدخال الرابط والعنوان أو الضغط على «إضافة فيديو جديد».', activeLang)}
            </p>
          </div>
          {!searchQuery && canManageVideos && (
            <button
              type="button"
              onClick={openAddModal}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs transition-all shadow-sm cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>{tr('إضافة فيديو جديد', activeLang)}</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
          {filteredTutorials.map((video, index) => {
            const orientation = getVideoOrientation(video);
            const isPortrait = orientation === 'portrait';
            const youtubeEmbed = getYouTubeEmbedUrl(video.videoUrl, isPortrait);
            const vimeoEmbed = getVimeoEmbedUrl(video.videoUrl);
            const rawCustomThumb = getRawCustomThumbnailUrl(video);
            const hasCustomThumbnail = Boolean(rawCustomThumb);
            const failedThumbUrl = failedThumbnailUrls[video.id];
            const isCustomThumbBroken = Boolean(rawCustomThumb && failedThumbUrl === rawCustomThumb);
            const coverImageUrl = getVideoCoverImageUrl(video, failedThumbUrl);
            const isVideoPlaying = Boolean(playingVideoIds[video.id]);
            const isUploadingThisCardThumb = uploadingCardThumbnailId === video.id;

            return (
              <div
                key={video.id}
                id={`tutorial-card-${video.id}`}
                className={`bg-white rounded-3xl border ${
                  isWatchVideosSection ? '' : 'border-slate-200/90'
                } shadow-sm hover:shadow-md transition-all overflow-hidden flex flex-col justify-between group ${
                  isPortrait
                    ? isWatchVideosSection
                      ? 'md:col-span-1'
                      : 'md:col-span-1 ring-1 ring-indigo-500/20'
                    : ''
                }`}
                style={
                  isWatchVideosSection
                    ? {
                        borderColor: watchColors.cardBorderColor || '#10b981',
                        borderWidth: '2px',
                      }
                    : undefined
                }
              >
                {/* Video Cover / Player Container: Never mounts or plays the player until the user clicks on the video */}
                <div
                  className={`relative w-full overflow-hidden ${
                    isPortrait
                      ? 'aspect-[9/16] max-h-[76vh] sm:max-h-[580px] flex items-center justify-center'
                      : 'aspect-video'
                  }`}
                  style={{
                    backgroundColor: isWatchVideosSection
                      ? watchColors.cardBgColor || '#022c22'
                      : '#022c22',
                  }}
                >
                  {!( !isMainPortalSection && isVideoPlaying ) ? (
                    <div
                      id={`tutorial-thumbnail-cover-${video.id}`}
                      onClick={() => {
                        if (isMainPortalSection) {
                          openImmersiveVideo(video);
                        } else {
                          setPlayingVideoIds((prev) => ({ ...prev, [video.id]: true }));
                        }
                      }}
                      className="relative w-full h-full flex items-center justify-center overflow-hidden select-none cursor-pointer group/cover"
                      style={{
                        background: isWatchVideosSection
                          ? `linear-gradient(135deg, ${watchColors.cardBgColor || '#022c22'} 0%, ${watchColors.cardSecondaryBgColor || '#042f2e'} 100%)`
                          : '#022c22',
                      }}
                      title={`اضغط لتشغيل الفيديو: ${video.title}`}
                    >
                      {/* Ambient background blur for portrait or non-filling covers */}
                      <div
                        className="absolute inset-0 z-0 bg-cover bg-center filter blur-xl opacity-40 scale-110 pointer-events-none"
                        style={{ backgroundImage: `url("${coverImageUrl}")` }}
                      />

                      {/* Video Cover Image */}
                      <img
                        key={`${video.id}-${coverImageUrl}`}
                        id={`tutorial-thumbnail-img-${video.id}`}
                        src={coverImageUrl}
                        alt={`غلاف الفيديو: ${video.title}`}
                        referrerPolicy="no-referrer"
                        onError={() => {
                          setFailedThumbnailUrls((prev) =>
                            prev[video.id] === coverImageUrl
                              ? prev
                              : { ...prev, [video.id]: coverImageUrl }
                          );
                        }}
                        className={`relative z-10 w-full h-full ${
                          isPortrait ? 'object-contain sm:object-cover' : 'object-cover'
                        } group-hover/cover:scale-105 transition-transform duration-500`}
                      />

                      {/* Dark Overlay & Play Button */}
                      <div
                        className="absolute inset-0 z-20 transition-colors flex flex-col items-center justify-center gap-3 p-4 text-center"
                        style={{
                          background: isWatchVideosSection
                            ? `linear-gradient(to top, ${hexToRgba(watchColors.cardBgColor || '#022c22', 0.85)} 0%, ${hexToRgba(watchColors.cardSecondaryBgColor || '#042f2e', 0.35)} 55%, rgba(0,0,0,0.35) 100%)`
                            : 'linear-gradient(to top, rgba(2,44,34,0.85), rgba(0,0,0,0.3), rgba(0,0,0,0.35))',
                        }}
                      >
                        <div
                          className={`w-16 h-16 sm:w-20 sm:h-20 rounded-full ${
                            isWatchVideosSection
                              ? ''
                              : 'bg-indigo-600/95 group-hover/cover:bg-indigo-500 text-white'
                          } flex items-center justify-center shadow-2xl backdrop-blur-md transform transition-all duration-300 group-hover/cover:scale-110 border-2 border-white/30`}
                          style={
                            isWatchVideosSection
                              ? {
                                  backgroundColor: watchColors.interactiveAccentColor || '#ff6b00',
                                  color: '#ffffff',
                                  boxShadow: `0 0 0 4px ${hexToRgba(watchColors.buttonFrameBgColor || '#065f46', 0.65)}`,
                                }
                              : undefined
                          }
                        >
                          <Play
                            className="w-8 h-8 sm:w-10 sm:h-10 translate-x-0.5"
                            style={{
                              fill: '#ffffff',
                              color: '#ffffff',
                            }}
                          />
                        </div>
                        <span
                          className="px-4 py-1.5 rounded-full backdrop-blur-md text-xs font-bold border shadow-md"
                          style={
                            isWatchVideosSection
                              ? {
                                  backgroundColor: hexToRgba(watchColors.badgeBgColor || '#064e3b', 0.9),
                                  color: watchColors.badgeTextColor || '#a7f3d0',
                                  borderColor: watchColors.cardBorderColor || '#10b981',
                                }
                              : {
                                  backgroundColor: 'rgba(2,44,34,0.85)',
                                  color: '#d1fae5',
                                  borderColor: 'rgba(52,211,153,0.3)',
                                }
                          }
                        >
                          {tr('اضغط لتشغيل الفيديو', activeLang)}
                        </span>
                      </div>
                    </div>
                  ) : youtubeEmbed ? (
                    <iframe
                      src={`${youtubeEmbed}&autoplay=1`}
                      title={video.title}
                      className="w-full h-full border-0 object-contain"
                      referrerPolicy="strict-origin-when-cross-origin"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
                      allowFullScreen
                    />
                  ) : vimeoEmbed ? (
                    <iframe
                      src={`${vimeoEmbed}&autoplay=1`}
                      title={video.title}
                      className="w-full h-full border-0 object-contain"
                      referrerPolicy="strict-origin-when-cross-origin"
                      allow="autoplay; fullscreen; picture-in-picture"
                      allowFullScreen
                    />
                  ) : (
                    <DirectVideoPlayer
                      src={video.videoUrl}
                      title={video.title}
                      poster={coverImageUrl}
                      autoPlay={true}
                      isPortrait={isPortrait}
                      hideOrientationControls={isMainPortalSection}
                      onDetectedDimensions={(w, h) => handleDetectedVideoDimensions(video.id, w, h)}
                      onOpenShortsModal={() => openImmersiveVideo(video)}
                      onToggleOrientation={() => toggleVideoOrientation(video.id, orientation)}
                    />
                  )}

                  {/* Top Badges Overlay */}
                  <div className="absolute top-3 start-3 z-20 flex items-center gap-1.5 pointer-events-none">
                    <span
                      className={`px-2.5 py-1 rounded-full text-[10px] font-black ${
                        isWatchVideosSection
                          ? ''
                          : 'bg-indigo-600/90 border-indigo-400/40 text-white'
                      } backdrop-blur-md border shadow-sm flex items-center gap-1`}
                      style={
                        isWatchVideosSection
                          ? {
                              backgroundColor: watchColors.interactiveAccentColor || '#ff6b00',
                              color: '#ffffff',
                              borderColor: watchColors.interactiveAccentColor || '#ff6b00',
                            }
                          : undefined
                      }
                    >
                      <span>#{index + 1}</span>
                    </span>

                    {/* Orientation Badge: Shorts 9:16 vs Landscape */}
                    {isPortrait ? (
                      <span
                        className="px-2.5 py-1 rounded-full text-[10px] font-black backdrop-blur-md border shadow-sm flex items-center gap-1"
                        style={
                          isWatchVideosSection
                            ? {
                                backgroundColor: hexToRgba(watchColors.badgeBgColor || '#064e3b', 0.92),
                                color: watchColors.badgeTextColor || '#a7f3d0',
                                borderColor: watchColors.cardBorderColor || '#10b981',
                              }
                            : {
                                backgroundColor: 'rgba(5,150,105,0.9)',
                                color: '#ffffff',
                                borderColor: 'rgba(52,211,153,0.4)',
                              }
                        }
                      >
                        <Smartphone className="w-3 h-3" style={{ color: isWatchVideosSection ? watchColors.interactiveAccentColor || '#ff6b00' : '#a7f3d0' }} />
                        <span>Shorts 9:16</span>
                      </span>
                    ) : (
                      <span
                        className="px-2.5 py-1 rounded-full text-[10px] font-black backdrop-blur-md border shadow-sm flex items-center gap-1"
                        style={
                          isWatchVideosSection
                            ? {
                                backgroundColor: hexToRgba(watchColors.badgeBgColor || '#064e3b', 0.92),
                                color: watchColors.badgeTextColor || '#a7f3d0',
                                borderColor: watchColors.cardBorderColor || '#10b981',
                              }
                            : {
                                backgroundColor: 'rgba(2,44,34,0.9)',
                                color: '#d1fae5',
                                borderColor: 'rgba(16,185,129,0.3)',
                              }
                        }
                      >
                        <Monitor className="w-3 h-3" style={{ color: isWatchVideosSection ? watchColors.interactiveAccentColor || '#ff6b00' : '#6ee7b7' }} />
                        <span>{tr('شاشة عريضة 16:9', activeLang)}</span>
                      </span>
                    )}

                    {video.duration && (
                      <span
                        className="px-2 py-1 rounded-full text-[10px] font-bold backdrop-blur-md border flex items-center gap-1"
                        style={
                          isWatchVideosSection
                            ? {
                                backgroundColor: hexToRgba(watchColors.cardBgColor || '#022c22', 0.88),
                                color: watchColors.badgeTextColor || '#a7f3d0',
                                borderColor: watchColors.cardBorderColor || '#10b981',
                              }
                            : {
                                backgroundColor: 'rgba(2,44,34,0.85)',
                                color: '#d1fae5',
                                borderColor: 'rgba(16,185,129,0.2)',
                              }
                        }
                      >
                        <Clock className="w-3 h-3" style={{ color: isWatchVideosSection ? watchColors.interactiveAccentColor || '#ff6b00' : '#ff6b00' }} />
                        <span>{video.duration}</span>
                      </span>
                    )}
                  </div>

                  {/* Quick Toggle Button (Top End) — hidden in Main Platform Portal so orientation stays strictly locked to each video's original ratio */}
                  {!isMainPortalSection && (
                    <div className="absolute top-3 end-3 z-20 flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => toggleVideoOrientation(video.id, orientation)}
                        className="px-2.5 py-1 rounded-xl text-white backdrop-blur-md border text-[10px] font-bold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
                        style={
                          isWatchVideosSection
                            ? {
                                backgroundColor: hexToRgba(watchColors.cardBgColor || '#022c22', 0.88),
                                color: watchColors.mainTitleColor || '#ffffff',
                                borderColor: watchColors.cardBorderColor || '#10b981',
                              }
                            : {
                                backgroundColor: 'rgba(2,44,34,0.85)',
                                borderColor: 'rgba(16,185,129,0.3)',
                              }
                        }
                        title={isPortrait ? tr('عرض أفقي', activeLang) : tr('نمط Shorts', activeLang)}
                      >
                        <RotateCcw className="w-3 h-3" style={{ color: isWatchVideosSection ? watchColors.interactiveAccentColor || '#ff6b00' : '#34d399' }} />
                        <span>{isPortrait ? tr('عرض أفقي', activeLang) : tr('نمط Shorts', activeLang)}</span>
                      </button>

                      {isPortrait && (
                        <button
                          type="button"
                          onClick={() => openImmersiveVideo(video)}
                          className="p-1.5 rounded-xl bg-emerald-600/90 hover:bg-emerald-600 text-white backdrop-blur-md border border-emerald-400/40 shadow-sm transition-all cursor-pointer"
                          title={tr('ملء الشاشة Shorts', activeLang)}
                        >
                          <Maximize2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Video Content & Controls */}
                <div className="p-5 flex-1 flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <h3
                        onClick={() => {
                          if (isMainPortalSection) {
                            openImmersiveVideo(video);
                          } else {
                            setPlayingVideoIds((prev) => ({ ...prev, [video.id]: true }));
                          }
                        }}
                        className={`font-black text-base leading-snug ${
                          isWatchVideosSection
                            ? 'px-3 py-1.5 rounded-xl transition-all cursor-pointer keep-white'
                            : 'text-slate-900 group-hover:text-indigo-600 transition-colors cursor-pointer'
                        }`}
                        style={
                          isWatchVideosSection
                            ? {
                                backgroundColor:
                                  watchColors.titleBgColor && watchColors.titleBgColor !== 'transparent'
                                    ? watchColors.titleBgColor
                                    : watchColors.cardBgColor || '#022c22',
                                color: watchColors.mainTitleColor || '#ffffff',
                              }
                            : undefined
                        }
                        title={video.title}
                      >
                        {video.title}
                      </h3>
                      {!isMainPortalSection && isPortrait && (
                        <button
                          type="button"
                          onClick={() => openImmersiveVideo(video)}
                          className="px-2.5 py-1 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-bold text-[11px] border border-emerald-200 flex items-center gap-1 shrink-0 cursor-pointer transition-all"
                          title="Shorts"
                        >
                          <Smartphone className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Shorts</span>
                        </button>
                      )}
                    </div>

                    {video.description ? (
                      <p className="text-xs text-slate-600 leading-relaxed line-clamp-3">
                        {video.description}
                      </p>
                    ) : (
                      <p className="text-xs text-slate-400 italic">{tr('شرح مرئي لكيفية استخدام المنصة ووظائفها.', activeLang)}</p>
                    )}

                    {/* Direct Inline Edit Fields on Card for Admin Management */}
                    {canManageVideos && (
                      <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200/90 space-y-2.5">
                        <div className="space-y-1">
                          <label className="block text-[11px] font-bold text-slate-600">
                            {tr('عنوان الفيديو', activeLang)}:
                          </label>
                          <input
                            type="text"
                            value={video.title}
                            onChange={(e) => handleInlineCardFieldChange(video.id, 'title', e.target.value)}
                            placeholder={tr('عنوان الفيديو', activeLang)}
                            className="w-full px-3 py-1.5 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs font-bold text-slate-900"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="block text-[11px] font-bold text-slate-600">
                            {tr('رابط الفيديو', activeLang)}:
                          </label>
                          <VideoUrlInput
                            value={video.videoUrl}
                            onValueChange={(val) => handleInlineCardFieldChange(video.id, 'videoUrl', val)}
                            placeholder="https://..."
                            className="w-full px-3 py-1.5 rounded-xl border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs font-mono text-slate-800 ltr"
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <input
                            type="file"
                            accept="image/jpeg,image/jpg,image/png,image/webp,image/*"
                            ref={(el) => {
                              cardThumbnailInputRefs.current[video.id] = el;
                            }}
                            onChange={(e) => handleCardThumbnailSelected(video.id, e)}
                            className="hidden"
                          />

                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              type="button"
                              disabled={isUploadingThisCardThumb}
                              onClick={() => cardThumbnailInputRefs.current[video.id]?.click()}
                              className="px-3 py-1.5 rounded-xl bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold text-[11px] flex items-center gap-1.5 transition-colors cursor-pointer"
                            >
                              {isUploadingThisCardThumb ? (
                                <>
                                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-indigo-600" />
                                  <span>{tr('جاري التحميل...', activeLang)}</span>
                                </>
                              ) : (
                                <>
                                  <ImageIcon className="w-3.5 h-3.5 text-indigo-600" />
                                  <span>{hasCustomThumbnail ? tr('تغيير صورة الغلاف', activeLang) : tr('رفع صورة غلاف', activeLang)}</span>
                                </>
                              )}
                            </button>

                            {hasCustomThumbnail && (
                              <button
                                type="button"
                                onClick={() => handleRemoveCardThumbnail(video.id)}
                                className="px-2.5 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-[11px] transition-colors cursor-pointer"
                                title={tr('إزالة الغلاف', activeLang)}
                              >
                                {tr('إزالة الغلاف', activeLang)}
                              </button>
                            )}
                          </div>

                          {isCustomThumbBroken && (
                            <div className="w-full px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-[11px] font-bold flex items-center gap-1.5">
                              <AlertCircle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                              <span>ملف صورة الغلاف السابقة لم يكن محفوظاً في التخزين السحابي؛ يرجى إعادة رفع صورة الغلاف ليتم حفظها بشكل دائم في Firebase.</span>
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={handleSaveAllModifications}
                            disabled={isSavingAll}
                            className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-[11px] flex items-center gap-1 shadow-xs transition-all cursor-pointer"
                          >
                            <Save className="w-3 h-3" />
                            <span>{tr('حفظ التعديلات', activeLang)}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Metadata & Actions Footer */}
                  <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-[11px] text-slate-400 font-medium">
                      <span>{formatLocalizedDate(video.createdAt, activeLang, { year: 'numeric', month: 'short', day: 'numeric' })}</span>
                      {video.addedBy && (
                        <>
                          <span>•</span>
                          <span className="text-slate-500 font-bold">{video.addedBy}</span>
                        </>
                      )}
                    </div>

                    {canManageVideos ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          id={`move-up-tutorial-btn-${video.id}`}
                          disabled={index === 0 || isReordering}
                          onClick={() => handleMoveVideo(index, 'up')}
                          className="p-1.5 rounded-xl bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-700 disabled:opacity-30 disabled:hover:bg-slate-100 disabled:hover:text-slate-700 transition-all cursor-pointer"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          id={`move-down-tutorial-btn-${video.id}`}
                          disabled={index === tutorials.length - 1 || isReordering}
                          onClick={() => handleMoveVideo(index, 'down')}
                          className="p-1.5 rounded-xl bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-slate-700 disabled:opacity-30 disabled:hover:bg-slate-100 disabled:hover:text-slate-700 transition-all cursor-pointer"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>

                        <button
                          type="button"
                          id={`edit-tutorial-btn-${video.id}`}
                          onClick={() => openEditModal(video)}
                          className="px-3 py-1.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer"
                          title={tr('تعديل الفيديو', activeLang)}
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>{tr('تعديل الفيديو', activeLang)}</span>
                        </button>

                        <button
                          type="button"
                          id={`delete-tutorial-btn-${video.id}`}
                          onClick={() => setDeletingTutorial(video)}
                          className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-rose-50 hover:text-rose-700 text-slate-700 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer"
                          title={tr('حذف', activeLang)}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{tr('حذف', activeLang)}</span>
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          id={`play-tutorial-btn-${video.id}`}
                          onClick={() => {
                            if (isMainPortalSection) {
                              openImmersiveVideo(video);
                            } else {
                              setPlayingVideoIds((prev) => ({
                                ...prev,
                                [video.id]: !prev[video.id],
                              }));
                            }
                          }}
                          className={`px-3.5 py-1.5 rounded-xl ${
                            isWatchVideosSection
                              ? 'bg-[#ff6b00] hover:bg-[#f06400] text-white'
                              : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                          } font-bold text-xs flex items-center gap-1.5 shadow-sm transition-all cursor-pointer`}
                        >
                          <Play className="w-3.5 h-3.5 fill-white" />
                          <span>
                            {!isMainPortalSection && isVideoPlaying
                              ? tr('إيقاف الفيديو', activeLang)
                              : tr('تشغيل الفيديو', activeLang)}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Responsive Video Player Popup Modal (Portaled Directly to document.body) */}
      {activeShortsVideo && (
        <ImmersiveVideoViewerModal
          video={activeShortsVideo}
          allVideos={filteredTutorials}
          getOrientation={getVideoOrientation}
          onDetectedDimensions={handleDetectedVideoDimensions}
          onClose={() => setActiveShortsVideo(null)}
          onReturnHome={isMainPortalSection ? onBack : undefined}
          onSelectVideo={(nextVid) => setActiveShortsVideo(nextVid)}
          forcePortrait916={isWatchVideosSection}
        />
      )}


      {/* Delete Confirmation Modal (Portaled directly to document.body) */}
      {deletingTutorial &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            id="tutorial-delete-modal-backdrop"
            dir={dir}
            className="fixed inset-0 z-[9990] flex items-center justify-center p-4 bg-slate-900/75 overflow-y-auto"
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setDeletingTutorial(null);
              }
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              onClick={(e) => e.stopPropagation()}
              className="bg-white w-full max-w-md rounded-3xl shadow-2xl border border-slate-200 p-6 space-y-4 text-center"
            >
              <div className="w-14 h-14 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto">
                <Trash2 className="w-7 h-7" />
              </div>

              <div className="space-y-1.5">
                <h3 className="text-base font-black text-slate-900">
                  {tr('تأكيد حذف فيديو الشرح', activeLang)}
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  «<span className="font-bold text-slate-900">{deletingTutorial.title}</span>»
                </p>
              </div>

              <div className="pt-2 flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setDeletingTutorial(null)}
                  className="px-5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs cursor-pointer"
                >
                  {tr('تراجع', activeLang)}
                </button>
                <button
                  type="button"
                  id="confirm-delete-tutorial-btn"
                  onClick={confirmDeleteTutorial}
                  className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black text-xs shadow-md cursor-pointer flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{tr('تأكيد الحذف النهائي', activeLang)}</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Bottom Save Bar for Mobile & Desktop (hidden while inline editor is open so it never overlaps inputs) */}
      {canManageVideos && !isAddModalOpen && (
        <div
          id="sticky-bottom-save-tutorials-bar"
          className={
            isMainPortalSection
              ? 'w-full bg-slate-900 text-white p-4 sm:p-5 rounded-2xl shadow-lg border border-indigo-500/40 flex flex-col sm:flex-row items-center justify-between gap-3'
              : 'fixed bottom-4 inset-x-4 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 sm:w-full sm:max-w-3xl z-40 bg-slate-900/95 backdrop-blur-md text-white p-3.5 sm:p-4 rounded-2xl shadow-2xl border border-indigo-500/40 flex flex-col sm:flex-row items-center justify-between gap-3'
          }
        >
          <div className="flex items-center gap-2.5 text-xs sm:text-sm font-bold text-center sm:text-start">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                hasPendingChanges ? 'bg-amber-400 animate-ping' : 'bg-emerald-400'
              }`}
            />
            <span>
              {tr('حفظ التعديلات', activeLang)}
            </span>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto justify-center sm:justify-end">
            <button
              type="button"
              id="sticky-bottom-save-tutorials-btn"
              onClick={handleSaveAllModifications}
              disabled={isSavingAll || isLoading}
              className={`w-full sm:w-auto px-6 py-2.5 rounded-xl font-black text-xs sm:text-sm flex items-center justify-center gap-2 shadow-lg transition-all cursor-pointer ${
                hasPendingChanges
                  ? 'bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 text-white ring-2 ring-emerald-300'
                  : 'bg-emerald-600 hover:bg-emerald-500 text-white'
              }`}
            >
              {isSavingAll ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>{tr('جاري حفظ التعديلات...', activeLang)}</span>
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  <span>{tr('حفظ التعديلات', activeLang)}</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
