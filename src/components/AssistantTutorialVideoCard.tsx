import React, { useState } from 'react';
import { ExternalLink, Play, Video } from 'lucide-react';
import type { AssistantTutorialVideo } from '../types';

interface AssistantTutorialVideoCardProps {
  video: AssistantTutorialVideo;
}

/**
 * Compact clickable YouTube tutorial preview card rendered strictly below
 * Smart Assistant responses for the 3 eligible topics:
 * discovering associations, donating to associations, and joining as a member.
 */
export const AssistantTutorialVideoCard: React.FC<AssistantTutorialVideoCardProps> = ({
  video,
}) => {
  const [thumbFailed, setThumbFailed] = useState(false);

  if (!video || !video.url) return null;

  return (
    <div className="mt-3 pt-2.5 border-t border-slate-100">
      <a
        href={video.url}
        target="_blank"
        rel="noopener noreferrer"
        className="group block rounded-xl border border-emerald-200/90 bg-emerald-50/40 hover:bg-emerald-50/80 hover:border-emerald-300 transition-colors overflow-hidden no-underline"
      >
        {/* Motivational Prompt Header */}
        <div className="px-3 py-2 flex items-start gap-2">
          <span className="w-5 h-5 rounded-md bg-emerald-600/10 text-emerald-700 flex items-center justify-center shrink-0 mt-0.5">
            <Video className="w-3 h-3" />
          </span>
          <p className="text-[11px] sm:text-xs font-semibold text-slate-800 leading-snug m-0">
            {video.promptText}
          </p>
        </div>

        {/* Compact 16:9 YouTube Thumbnail Preview */}
        <div className="relative mx-2.5 rounded-lg overflow-hidden bg-slate-900 aspect-video border border-slate-200/70">
          {!thumbFailed && video.thumbnailUrl ? (
            <img
              src={video.thumbnailUrl}
              alt={video.promptText}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setThumbFailed(true)}
              className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-slate-800 to-slate-900 text-slate-200">
              <Video className="w-6 h-6 text-emerald-400" />
              <span className="text-[11px] font-medium">YouTube · SYOMAX</span>
            </div>
          )}

          {/* Subtle dark scrim + centered Play button */}
          <div className="absolute inset-0 bg-slate-950/25 group-hover:bg-slate-950/15 transition-colors flex items-center justify-center">
            <span className="w-11 h-11 rounded-full bg-red-600 group-hover:bg-red-500 text-white shadow-lg flex items-center justify-center transition-transform duration-200 group-hover:scale-105">
              <Play className="w-5 h-5 fill-current ms-0.5" />
            </span>
          </div>
        </div>

        {/* Direct Clickable Video URL Footer */}
        <div className="px-3 py-2 flex items-center justify-between gap-2 text-[11px] text-emerald-700 group-hover:text-emerald-800 font-medium">
          <span className="truncate font-mono" dir="ltr">
            {video.url}
          </span>
          <ExternalLink className="w-3.5 h-3.5 shrink-0" />
        </div>
      </a>
    </div>
  );
};
