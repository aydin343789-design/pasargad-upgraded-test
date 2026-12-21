import React, { useEffect, useState } from 'react';
import { Bookmark, Megaphone, Users } from 'lucide-react';
import { getInitials } from '../core/encoding';
import type { ChatKind } from '../core/types';

interface AvatarProps {
  name: string;
  color: string;
  src?: string;
  fallbackSrc?: string;
  kind?: ChatKind;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  online?: boolean;
  className?: string;
}

const SIZE_MAP = {
  xs: 'w-7 h-7 text-[11px]',
  sm: 'w-9 h-9 text-xs',
  md: 'w-[54px] h-[54px] text-[15px]',
  lg: 'w-14 h-14 text-base',
  xl: 'w-20 h-20 text-2xl',
};

const ICON_SIZE = {
  xs: 13,
  sm: 16,
  md: 20,
  lg: 24,
  xl: 32,
};

export const Avatar: React.FC<AvatarProps> = ({
  name,
  color,
  src,
  fallbackSrc,
  kind = 'direct',
  size = 'md',
  online = false,
  className = '',
}) => {
  const candidates = [src, fallbackSrc].filter((value, idx, arr): value is string => Boolean(value) && arr.indexOf(value) === idx);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setAttempt(0);
  }, [src, fallbackSrc]);

  const activeSrc = candidates[attempt];

  return (
    <div
      className={`relative shrink-0 rounded-full flex items-center justify-center overflow-hidden font-bold text-white shadow-xs ${SIZE_MAP[size]} ${className}`}
      style={{ background: color }}
      aria-hidden="true"
    >
      {activeSrc ? (
        <img
          src={activeSrc}
          alt=""
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover"
          onError={() => setAttempt((prev) => prev + 1)}
        />
      ) : kind === 'saved' ? (
        <Bookmark size={ICON_SIZE[size]} fill="currentColor" strokeWidth={1.8} />
      ) : kind === 'channel' ? (
        <Megaphone size={ICON_SIZE[size]} strokeWidth={2} />
      ) : kind === 'group' ? (
        <Users size={ICON_SIZE[size]} strokeWidth={2} />
      ) : (
        <span className="leading-none tracking-tight">{getInitials(name)}</span>
      )}

      {online && (
        <span
          className="absolute bottom-0 right-0 w-3 h-3 rounded-full border-2"
          style={{
            backgroundColor: '#2ea043',
            borderColor: 'var(--tg-bg)',
          }}
        />
      )}
    </div>
  );
};
