import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { X, ExternalLink, Download, FileText, Image as ImageIcon, Video as VideoIcon, Loader2, ShieldAlert } from 'lucide-react';
import { Language } from '../types';
import { translations } from '../translations';
import { VideoPlayer } from '../utils/videoUtils';
import { tr } from '../i18n/tr';
import {
  downloadAuthorizedActivityProof,
  fetchAuthorizedActivityProofBlob,
} from '../api/activitiesApi';

interface MediaViewerModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  mediaUrl: string;
  type: 'image' | 'video' | 'document';
  description?: string;
  lang: Language;
  activityId?: string;
  tenantId?: string;
  isProofDocument?: boolean;
}

export const MediaViewerModal: React.FC<MediaViewerModalProps> = ({
  isOpen,
  onClose,
  title,
  mediaUrl,
  type,
  description,
  lang,
  activityId,
  tenantId,
  isProofDocument = false,
}) => {
  const _t = translations[lang];

  const requiresAuthorizedFetch = Boolean(
    isOpen &&
      mediaUrl &&
      type !== 'video' &&
      ((isProofDocument && (activityId || mediaUrl.startsWith('/api/'))) ||
        mediaUrl.startsWith('/api/activities/') ||
        mediaUrl.includes('activity_proof-'))
  );

  const [resolvedUrl, setResolvedUrl] = useState<string>(requiresAuthorizedFetch ? '' : mediaUrl);
  const [resolvedMime, setResolvedMime] = useState<string>('');
  const [resolvedFileName, setResolvedFileName] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(requiresAuthorizedFetch);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState<boolean>(false);

  useEffect(() => {
    if (!isOpen || !mediaUrl) {
      setResolvedUrl('');
      setLoadError(null);
      setIsLoading(false);
      return;
    }

    if (!requiresAuthorizedFetch) {
      setResolvedUrl(mediaUrl);
      setResolvedMime('');
      setResolvedFileName('');
      setLoadError(null);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    let createdBlobUrl: string | null = null;

    setIsLoading(true);
    setLoadError(null);
    setResolvedUrl('');

    fetchAuthorizedActivityProofBlob({
      activityId,
      proofUrl: mediaUrl,
      tenantId,
      download: false,
    }).then((res) => {
      if (cancelled) {
        if (res.blobUrl) {
          try {
            URL.revokeObjectURL(res.blobUrl);
          } catch {}
        }
        return;
      }

      setIsLoading(false);
      if (!res.ok) {
        setLoadError(res.error || tr('غير مصرح بالوصول إلى وثيقة الإثبات.', lang));
        return;
      }

      if (res.blobUrl) {
        createdBlobUrl = res.blobUrl;
        setResolvedUrl(res.blobUrl);
      } else if (res.externalUrl) {
        setResolvedUrl(res.externalUrl);
      } else {
        setLoadError(tr('تعذر تحميل وثيقة الإثبات.', lang));
      }

      if (res.mimeType) setResolvedMime(res.mimeType);
      if (res.fileName) setResolvedFileName(res.fileName);
    });

    return () => {
      cancelled = true;
      if (createdBlobUrl) {
        try {
          URL.revokeObjectURL(createdBlobUrl);
        } catch {}
      }
    };
  }, [isOpen, mediaUrl, activityId, tenantId, requiresAuthorizedFetch, lang]);

  if (!isOpen || !mediaUrl) return null;

  const effectiveUrl = resolvedUrl;
  const lowerMime = resolvedMime.toLowerCase();
  const lowerOrig = mediaUrl.toLowerCase();
  const lowerFile = resolvedFileName.toLowerCase();

  const isPdf =
    lowerMime.includes('pdf') ||
    lowerOrig.startsWith('data:application/pdf') ||
    lowerOrig.includes('.pdf') ||
    lowerFile.endsWith('.pdf');

  const isWord =
    lowerMime.includes('word') ||
    lowerMime.includes('msword') ||
    lowerOrig.includes('word') ||
    lowerOrig.endsWith('.doc') ||
    lowerOrig.endsWith('.docx') ||
    lowerFile.endsWith('.doc') ||
    lowerFile.endsWith('.docx');

  const handleAuthorizedDownload = async () => {
    if (isDownloading) return;
    setIsDownloading(true);
    try {
      const res = await downloadAuthorizedActivityProof({
        activityId,
        proofUrl: mediaUrl,
        tenantId,
        fileName: resolvedFileName || title || 'document',
      });
      if (!res.ok && res.error) {
        setLoadError(res.error);
      }
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-950/85 backdrop-blur-md"
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.95 }}
        className="bg-slate-900 border border-slate-700/80 rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-slate-800 bg-slate-900/90 text-white">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-emerald-500/20 text-emerald-400">
              {type === 'image' && <ImageIcon className="w-5 h-5" />}
              {type === 'video' && <VideoIcon className="w-5 h-5" />}
              {type === 'document' && <FileText className="w-5 h-5" />}
            </div>
            <div>
              <h4 className="font-bold text-sm sm:text-base line-clamp-1">{title}</h4>
              <span className="text-xs text-slate-400">
                {type === 'image' ? tr('معاينة صورة الإثبات', lang) : ''}
                {type === 'video' ? tr('فيديو توثيقي للنشاط', lang) : ''}
                {type === 'document' ? tr('فاتورة / وصل معتمد', lang) : ''}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {requiresAuthorizedFetch ? (
              <button
                type="button"
                disabled={isLoading || Boolean(loadError) || isDownloading}
                onClick={handleAuthorizedDownload}
                className="p-2 rounded-lg bg-slate-800 hover:bg-emerald-600 disabled:opacity-50 text-slate-300 hover:text-white transition-colors flex items-center gap-1 text-xs font-bold cursor-pointer"
                title={tr('تحميل الملف', lang)}
              >
                <Download className="w-4 h-4" />
                <span className="hidden sm:inline">{tr('تحميل', lang)}</span>
              </button>
            ) : (
              <a
                href={effectiveUrl || mediaUrl}
                download={title || 'document'}
                className="p-2 rounded-lg bg-slate-800 hover:bg-emerald-600 text-slate-300 hover:text-white transition-colors flex items-center gap-1 text-xs font-bold"
                title={tr('تحميل الملف', lang)}
              >
                <Download className="w-4 h-4" />
                <span className="hidden sm:inline">{tr('تحميل', lang)}</span>
              </a>
            )}
            {effectiveUrl && !loadError && (
              <a
                href={effectiveUrl}
                target="_blank"
                rel="noreferrer"
                className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors"
                title={tr('فتح في نافذة جديدة', lang)}
              >
                <ExternalLink className="w-4 h-4" />
              </a>
            )}
            <button
              onClick={onClose}
              className="p-2 rounded-lg bg-slate-800 hover:bg-rose-600 text-slate-300 hover:text-white transition-colors cursor-pointer"
              title={tr('إغلاق', lang)}
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-auto p-4 flex items-center justify-center bg-black/40 min-h-[350px]">
          {isLoading ? (
            <div className="flex flex-col items-center justify-center gap-3 text-slate-300 py-12">
              <Loader2 className="w-8 h-8 animate-spin text-emerald-400" />
              <p className="text-xs sm:text-sm font-medium">{tr('جاري التحقق من الصلاحية وتحميل الوثيقة...', lang)}</p>
            </div>
          ) : loadError ? (
            <div className="p-8 rounded-2xl bg-slate-800 border border-rose-500/40 text-center space-y-3 max-w-md mx-auto text-white">
              <div className="w-14 h-14 rounded-2xl bg-rose-500/20 text-rose-400 flex items-center justify-center mx-auto">
                <ShieldAlert className="w-7 h-7" />
              </div>
              <h3 className="font-bold text-base text-rose-300">{tr('تعذر عرض الوثيقة', lang)}</h3>
              <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">{loadError}</p>
            </div>
          ) : type === 'video' ? (
            <div className="w-full max-h-[65vh] rounded-lg overflow-hidden shadow-lg flex items-center justify-center">
              <VideoPlayer
                url={effectiveUrl}
                title={title}
                autoPlay={true}
                className="w-full aspect-video max-h-[65vh]"
              />
            </div>
          ) : isPdf ? (
            <div className="w-full h-[65vh] rounded-lg overflow-hidden bg-slate-800 shadow-lg">
              <iframe
                src={effectiveUrl}
                title={title}
                className="w-full h-full border-0 rounded-lg"
              />
            </div>
          ) : isWord ? (
            <div className="p-8 rounded-2xl bg-slate-800 border border-slate-700 text-center space-y-4 max-w-md mx-auto text-white">
              <div className="w-16 h-16 rounded-2xl bg-blue-500/20 text-blue-400 flex items-center justify-center mx-auto">
                <FileText className="w-8 h-8" />
              </div>
              <div>
                <h3 className="font-bold text-base">{title}</h3>
                <p className="text-xs text-slate-400 mt-1">
                  {tr('مستند Word (DOC / DOCX) - جاهز للتحميل والاطلاع', lang)}
                </p>
              </div>
              {requiresAuthorizedFetch ? (
                <button
                  type="button"
                  onClick={handleAuthorizedDownload}
                  disabled={isDownloading}
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition-all shadow-md cursor-pointer"
                >
                  <Download className="w-4 h-4" />
                  <span>{tr('تحميل المستند الآن', lang)}</span>
                </button>
              ) : (
                <a
                  href={effectiveUrl}
                  download={title.endsWith('.docx') || title.endsWith('.doc') ? title : `${title}.docx`}
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition-all shadow-md"
                >
                  <Download className="w-4 h-4" />
                  <span>{tr('تحميل المستند الآن', lang)}</span>
                </a>
              )}
            </div>
          ) : (
            <img
              src={effectiveUrl}
              alt={title}
              className="max-h-[65vh] max-w-full object-contain rounded-lg shadow-lg"
              onError={(e) => {
                if (isProofDocument || requiresAuthorizedFetch) {
                  setLoadError(tr('تعذر عرض صورة وثيقة الإثبات.', lang));
                } else {
                  (e.target as HTMLImageElement).src =
                    'https://images.unsplash.com/photo-1554224155-8d04cb21cd6c?auto=format&fit=crop&w=600&q=80';
                }
              }}
            />
          )}
        </div>

        {description && (
          <div className="p-4 bg-slate-900 border-t border-slate-800 text-xs sm:text-sm text-slate-300">
            <p>{description}</p>
          </div>
        )}
      </motion.div>
    </div>
  );
};
