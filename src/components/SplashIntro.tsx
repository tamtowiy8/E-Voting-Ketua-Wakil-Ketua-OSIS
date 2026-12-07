import { useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { ShieldCheck, Vote } from 'lucide-react';
import { unlockSpeechAndAudio } from '../utils/voiceNarrator';

interface SplashIntroProps {
  schoolName: string;
  logoUrl?: string;
  isPlatformContext?: boolean;
  onComplete: () => void;
}

export function SplashIntro({
  schoolName,
  logoUrl,
  isPlatformContext = false,
  onComplete,
}: SplashIntroProps) {
  const [exiting, setExiting] = useState(false);
  const [logoError, setLogoError] = useState(false);
  const completedRef = useRef(false);

  useEffect(() => {
    setLogoError(false);
  }, [logoUrl]);

  const finishIntro = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    onComplete();
  }, [onComplete]);

  useEffect(() => {
    const fadeTimer = window.setTimeout(() => {
      setExiting(true);
    }, 2250);

    const doneTimer = window.setTimeout(() => {
      finishIntro();
    }, 2700);

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
    };
  }, [finishIntro]);

  return (
    <motion.div
      data-testid="splash-intro"
      initial={{ opacity: 1 }}
      animate={{ opacity: exiting ? 0 : 1 }}
      transition={{ duration: 0.42, ease: 'easeOut' }}
      onPointerDown={() => unlockSpeechAndAudio()}
      role="status"
      aria-live="polite"
      aria-label={`Komisi Pemilihan Pengurus OSIS (KPPO) ${schoolName}`}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center px-6 text-center text-white overflow-hidden select-none"
      style={{ backgroundColor: 'var(--app-primary, #0F1E3D)' }}
    >
      {/* Radial glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-30"
        style={{
          background:
            'radial-gradient(circle at 50% 42%, var(--app-accent, #D97706) 0%, transparent 58%)',
        }}
      />

      <div className="relative z-10 max-w-3xl w-full flex flex-col items-center">
        {/* Emblem with orbital ring reveal */}
        <div className="relative w-28 h-28 sm:w-32 sm:h-32 flex items-center justify-center mb-7">
          <motion.div
            aria-hidden="true"
            initial={{ opacity: 0, scale: 0.7 }}
            animate={{ opacity: 0.7, scale: 1.05, rotate: 360 }}
            transition={{
              opacity: { duration: 0.5 },
              scale: { duration: 0.7 },
              rotate: { duration: 8, repeat: Infinity, ease: 'linear' },
            }}
            className="absolute inset-0 rounded-full border-2 border-dashed border-white/25"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.65, y: 14 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
            className="w-20 h-20 sm:w-24 sm:h-24 rounded-2xl bg-white p-2 shadow-2xl flex items-center justify-center overflow-hidden"
          >
            {logoUrl && !logoError ? (
              <img
                src={logoUrl}
                alt={`Logo ${schoolName}`}
                referrerPolicy="no-referrer"
                onError={() => setLogoError(true)}
                className="w-full h-full object-contain"
              />
            ) : isPlatformContext ? (
              <ShieldCheck className="w-10 h-10" style={{ color: 'var(--app-primary, #0F1E3D)' }} />
            ) : (
              <Vote className="w-10 h-10" style={{ color: 'var(--app-primary, #0F1E3D)' }} />
            )}
          </motion.div>
        </div>

        <motion.p
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2, duration: 0.45 }}
          className="text-xs sm:text-sm font-mono font-bold tracking-[0.28em] uppercase mb-3"
          style={{ color: 'var(--app-accent, #FBBF24)' }}
        >
          SISTEM E-VOTING RESMI
        </motion.p>

        <motion.h1
          initial={{ opacity: 0, y: 18, letterSpacing: '0.08em' }}
          animate={{ opacity: 1, y: 0, letterSpacing: '0.02em' }}
          transition={{ delay: 0.35, duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
          className="text-xl sm:text-3xl md:text-4xl font-extrabold leading-tight tracking-tight text-balance text-white"
        >
          KOMISI PEMILIHAN PENGURUS OSIS (KPPO)
        </motion.h1>

        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.6, duration: 0.5 }}
          className="mt-2.5 text-lg sm:text-2xl font-bold tracking-wide"
          style={{ color: 'var(--app-accent, #FBBF24)' }}
        >
          {schoolName}
        </motion.p>

        {/* Animated Progress Bar */}
        <div className="mt-8 w-56 sm:w-72 h-1.5 rounded-full bg-white/15 overflow-hidden">
          <motion.div
            initial={{ x: '-100%' }}
            animate={{ x: '0%' }}
            transition={{ delay: 0.25, duration: 1.9, ease: [0.22, 1, 0.36, 1] }}
            className="h-full w-full rounded-full"
            style={{ backgroundColor: 'var(--app-accent, #D97706)' }}
          />
        </div>
      </div>

      <motion.button
        type="button"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 0.45, duration: 0.35 }}
        data-testid="splash-enter-btn"
        onClick={() => {
          unlockSpeechAndAudio();
          finishIntro();
        }}
        className="relative z-10 mt-10 px-5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-semibold text-slate-100 transition-colors cursor-pointer"
      >
        Masuk Aplikasi
      </motion.button>
    </motion.div>
  );
}
