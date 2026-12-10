'use client';

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, Loader2, RefreshCw, ShieldCheck } from 'lucide-react';

// Pure-JS FIPS 180-4 SHA-256 fallback for environments where crypto.subtle is unavailable (e.g. non-HTTPS local LAN)
function sha256FallbackHex(ascii: string): string {
  const rightRotate = (value: number, amount: number) =>
    (value >>> amount) | (value << (32 - amount));

  const mathPow = Math.pow;
  const maxWord = mathPow(2, 32);
  const words: number[] = [];
  const asciiBitLength = ascii.length * 8;

  const hash: number[] = [];
  const k: number[] = [];
  let primeCounter = 0;

  const isComposite: Record<number, number> = {};
  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (let i = 0; i < 313; i += candidate) {
        isComposite[i] = candidate;
      }
      hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
    }
  }

  let padded = ascii + '\x80';
  while ((padded.length % 64) - 56) padded += '\x00';
  for (let i = 0; i < padded.length; i++) {
    const j = padded.charCodeAt(i);
    words[i >> 2] |= j << (((3 - i) % 4) * 8);
  }
  words[words.length] = (asciiBitLength / maxWord) | 0;
  words[words.length] = asciiBitLength;

  for (let j = 0; j < words.length; ) {
    const w = words.slice(j, (j += 16));
    const oldHash = hash.slice(0);

    for (let i = 0; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];

      const a = hash[0];
      const e = hash[4];
      const temp1 =
        hash[7] +
        (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
        ((e & hash[5]) ^ (~e & hash[6])) +
        k[i] +
        (w[i] =
          i < 16
            ? w[i]
            : (w[i - 16] +
                (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                w[i - 7] +
                (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
              0);
      const temp2 =
        (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
        ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));

      hash.unshift((temp1 + temp2) | 0);
      hash[4] = (hash[4] + temp1) | 0;
      hash.pop();
    }

    for (let i = 0; i < 8; i++) {
      hash[i] = (hash[i] + oldHash[i]) | 0;
    }
  }

  let result = '';
  for (let i = 0; i < 8; i++) {
    for (let j = 3; j + 1; j--) {
      const b = (hash[i] >> (j * 8)) & 255;
      result += (b < 16 ? '0' : '') + b.toString(16);
    }
  }
  return result;
}

async function sha256Hex(input: string): Promise<string> {
  if (typeof window !== 'undefined' && window.crypto?.subtle) {
    const encoded = new TextEncoder().encode(input);
    const hashBuffer = await window.crypto.subtle.digest('SHA-256', encoded);
    const bytes = new Uint8Array(hashBuffer);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  return sha256FallbackHex(input);
}

async function solveProofOfWork(nonce: string, difficulty: number): Promise<number> {
  const prefix = '0'.repeat(Math.max(1, Math.min(difficulty, 5)));
  let counter = 0;
  while (counter < 250_000) {
    const hex = await sha256Hex(`${nonce}:${counter}`);
    if (hex.startsWith(prefix)) {
      return counter;
    }
    counter++;
    if (counter % 500 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  throw new Error('Verification timed out. Please try again.');
}

interface ChallengeData {
  token: string;
  nonce: string;
  difficulty: number;
  captchaImage: string;
}

export interface BotGuardPayload {
  botField: string;
  website: string;
  companyWebsite: string;
  faxNumber: string;
  formToken: string;
  powSolution: string;
  captchaAnswer: string;
  humanVerified: boolean;
}

export interface FormBotGuardState {
  captchaImage: string | null;
  captchaAnswer: string;
  setCaptchaAnswer: (val: string) => void;
  isReady: boolean;
  isVerifying: boolean;
  isLoadingToken: boolean;
  hasError: boolean;
  honeypotWebsite: string;
  honeypotCompanyUrl: string;
  honeypotFax: string;
  setHoneypotWebsite: (val: string) => void;
  setHoneypotCompanyUrl: (val: string) => void;
  setHoneypotFax: (val: string) => void;
  answerInputRef: React.RefObject<HTMLInputElement | null>;
  ensurePowSolved: () => void;
  refreshChallenge: () => Promise<void>;
  getGuardPayload: () => BotGuardPayload;
  validateBeforeSubmit: (isEs?: boolean) => string | null;
}

export function useFormBotGuard(enabled = true): FormBotGuardState {
  const [challenge, setChallenge] = useState<ChallengeData | null>(null);
  const [captchaAnswer, setCaptchaAnswerState] = useState('');
  const [powSolution, setPowSolution] = useState<string>('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [isLoadingToken, setIsLoadingToken] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [honeypotWebsite, setHoneypotWebsite] = useState('');
  const [honeypotCompanyUrl, setHoneypotCompanyUrl] = useState('');
  const [honeypotFax, setHoneypotFax] = useState('');

  const answerInputRef = useRef<HTMLInputElement | null>(null);
  const solvingNonceRef = useRef<string | null>(null);

  const solveForChallenge = useCallback(async (active: ChallengeData) => {
    if (solvingNonceRef.current === active.nonce) return;
    solvingNonceRef.current = active.nonce;
    setIsVerifying(true);
    try {
      const solution = await solveProofOfWork(active.nonce, active.difficulty);
      if (solvingNonceRef.current === active.nonce) {
        setPowSolution(String(solution));
      }
    } catch {
      if (solvingNonceRef.current === active.nonce) {
        setHasError(true);
      }
    } finally {
      if (solvingNonceRef.current === active.nonce) {
        setIsVerifying(false);
      }
    }
  }, []);

  const refreshChallenge = useCallback(async () => {
    solvingNonceRef.current = null;
    setCaptchaAnswerState('');
    setPowSolution('');
    setHasError(false);
    setIsLoadingToken(true);
    try {
      const res = await fetch('/api/form-token', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!res.ok) {
        throw new Error('Could not initialize security check.');
      }
      const data = await res.json();
      if (data?.success && data.token && data.nonce && data.captchaImage) {
        setChallenge({
          token: data.token,
          nonce: data.nonce,
          difficulty: Number(data.difficulty) || 3,
          captchaImage: data.captchaImage,
        });
      } else {
        throw new Error('Invalid security challenge.');
      }
    } catch {
      setChallenge(null);
      setHasError(true);
    } finally {
      setIsLoadingToken(false);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refreshChallenge();
  }, [enabled, refreshChallenge]);

  const ensurePowSolved = useCallback(() => {
    if (!challenge || powSolution) return;
    void solveForChallenge(challenge);
  }, [challenge, powSolution, solveForChallenge]);

  const setCaptchaAnswer = useCallback(
    (raw: string) => {
      // Allow digits only (max 2 digits since sums are 2..18)
      const digitsOnly = raw.replace(/\D/g, '').slice(0, 2);
      setCaptchaAnswerState(digitsOnly);
      if (challenge && !powSolution) {
        void solveForChallenge(challenge);
      }
    },
    [challenge, powSolution, solveForChallenge]
  );

  const isAnswerFilled = /^\d{1,2}$/.test(captchaAnswer.trim());
  const isReady = Boolean(challenge?.token && powSolution && isAnswerFilled);

  const getGuardPayload = useCallback(
    (): BotGuardPayload => ({
      botField: honeypotWebsite || honeypotCompanyUrl || honeypotFax,
      website: honeypotWebsite,
      companyWebsite: honeypotCompanyUrl,
      faxNumber: honeypotFax,
      formToken: challenge?.token || '',
      powSolution,
      captchaAnswer: captchaAnswer.trim(),
      humanVerified: isReady,
    }),
    [
      captchaAnswer,
      challenge,
      honeypotCompanyUrl,
      honeypotFax,
      honeypotWebsite,
      isReady,
      powSolution,
    ]
  );

  const validateBeforeSubmit = useCallback(
    (isEs = false): string | null => {
      if (!challenge?.token) {
        void refreshChallenge();
        return isEs
          ? 'La verificación de seguridad se está recargando. Intente de nuevo en un momento.'
          : 'Security verification is reloading. Please try again in a moment.';
      }
      if (!/^\d{1,2}$/.test(captchaAnswer.trim())) {
        answerInputRef.current?.focus();
        return isEs
          ? 'Por favor resuelva la suma matemática de verificación antes de enviar.'
          : 'Please solve the math sum verification (e.g. 2 + 2 = 4) before submitting.';
      }
      if (!powSolution) {
        void solveForChallenge(challenge);
        return isEs
          ? 'Completando verificación de seguridad. Pulse enviar de nuevo.'
          : 'Completing security verification. Please click submit again.';
      }
      return null;
    },
    [captchaAnswer, challenge, powSolution, refreshChallenge, solveForChallenge]
  );

  return {
    captchaImage: challenge?.captchaImage || null,
    captchaAnswer,
    setCaptchaAnswer,
    isReady,
    isVerifying,
    isLoadingToken,
    hasError,
    honeypotWebsite,
    honeypotCompanyUrl,
    honeypotFax,
    setHoneypotWebsite,
    setHoneypotCompanyUrl,
    setHoneypotFax,
    answerInputRef,
    ensurePowSolved,
    refreshChallenge,
    getGuardPayload,
    validateBeforeSubmit,
  };
}

interface FormBotGuardProps {
  guard: FormBotGuardState;
  isEs?: boolean;
  compact?: boolean;
}

export const FormBotGuard: React.FC<FormBotGuardProps> = ({
  guard,
  isEs = false,
  compact = false,
}) => {
  const answerId = useId();
  const statusId = useId();
  const hpWebsiteId = useId();
  const hpCompanyUrlId = useId();
  const hpFaxId = useId();

  return (
    <>
      {/* Hidden Honeypot Traps — invisible to humans, screen readers, and keyboard Tab order */}
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          left: '-9999px',
          top: 'auto',
          width: '1px',
          height: '1px',
          overflow: 'hidden',
          opacity: 0,
          pointerEvents: 'none',
        }}
      >
        <label htmlFor={hpWebsiteId}>Website</label>
        <input
          id={hpWebsiteId}
          type="text"
          name="website"
          tabIndex={-1}
          autoComplete="new-password"
          value={guard.honeypotWebsite}
          onChange={(e) => guard.setHoneypotWebsite(e.target.value)}
        />
        <label htmlFor={hpCompanyUrlId}>Company URL</label>
        <input
          id={hpCompanyUrlId}
          type="text"
          name="companyWebsite"
          tabIndex={-1}
          autoComplete="new-password"
          value={guard.honeypotCompanyUrl}
          onChange={(e) => guard.setHoneypotCompanyUrl(e.target.value)}
        />
        <label htmlFor={hpFaxId}>Fax Number</label>
        <input
          id={hpFaxId}
          type="text"
          name="faxNumber"
          tabIndex={-1}
          autoComplete="new-password"
          value={guard.honeypotFax}
          onChange={(e) => guard.setHoneypotFax(e.target.value)}
        />
      </div>

      {/* Accessible Vector-SVG Math Sum CAPTCHA Widget */}
      <div
        className={`rounded-xl border transition-all ${
          guard.isReady
            ? 'border-emerald-300 bg-emerald-50/60'
            : guard.hasError
            ? 'border-red-300 bg-red-50/70'
            : 'border-slate-200 bg-slate-50/80 hover:border-[#062F57]/40'
        } ${compact ? 'p-3' : 'p-4'}`}
      >
        <div className="flex items-center justify-between gap-2 mb-2.5">
          <label
            htmlFor={answerId}
            className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-[#062F57]"
          >
            <ShieldCheck className="size-4 text-[#EF3340] shrink-0" aria-hidden="true" />
            <span>
              {isEs
                ? 'Verificación Humana — Resuelva la Suma *'
                : 'Human Verification — Solve the Sum *'}
            </span>
          </label>

          <button
            type="button"
            onClick={() => void guard.refreshChallenge()}
            disabled={guard.isLoadingToken}
            aria-label={isEs ? 'Cargar nueva suma' : 'Load new math problem'}
            title={isEs ? 'Nueva suma' : 'New math problem'}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-slate-200 text-[10px] font-bold uppercase tracking-wider text-slate-600 hover:text-[#062F57] hover:border-[#062F57]/40 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`size-3 ${guard.isLoadingToken ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{isEs ? 'Cambiar' : 'New'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Server-rendered Vector SVG Math Challenge */}
          <div className="h-[46px] min-w-[164px] rounded-lg border border-slate-200 bg-white flex items-center justify-center overflow-hidden shrink-0">
            {guard.isLoadingToken ? (
              <Loader2 className="size-5 text-[#062F57] animate-spin" aria-hidden="true" />
            ) : guard.captchaImage ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={guard.captchaImage}
                alt={
                  isEs
                    ? 'Imagen de suma matemática de seguridad'
                    : 'Security math addition problem image'
                }
                width={164}
                height={46}
                draggable={false}
                className="block h-[46px] w-[164px] select-none pointer-events-none"
              />
            ) : (
              <span className="text-[11px] font-semibold text-red-600 px-3">
                {isEs ? 'Error al cargar' : 'Failed to load'}
              </span>
            )}
          </div>

          {/* Numeric Answer Input */}
          <div className="flex items-center gap-2 flex-1 min-w-[120px]">
            <input
              ref={guard.answerInputRef}
              id={answerId}
              type="text"
              name="captchaAnswer"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={2}
              required
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="done"
              aria-describedby={statusId}
              placeholder={isEs ? 'Suma' : 'Answer'}
              value={guard.captchaAnswer}
              onFocus={() => guard.ensurePowSolved()}
              onChange={(e) => guard.setCaptchaAnswer(e.target.value)}
              className="w-24 sm:w-28 h-[46px] px-3 rounded-xl border border-slate-300 bg-white text-center font-mono text-base font-extrabold text-[#0F172A] placeholder:text-xs placeholder:font-sans placeholder:font-semibold placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#062F57] focus:border-[#062F57] transition-all"
            />

            <div className="shrink-0">
              {guard.isVerifying ? (
                <Loader2 className="size-5 text-[#062F57] animate-spin" aria-hidden="true" />
              ) : guard.isReady ? (
                <CheckCircle2 className="size-5 text-emerald-600" aria-hidden="true" />
              ) : null}
            </div>
          </div>
        </div>

        <p
          id={statusId}
          aria-live="polite"
          className={`text-[11px] font-medium mt-2 ${
            guard.hasError
              ? 'text-red-600'
              : guard.isReady
              ? 'text-emerald-700'
              : 'text-slate-500'
          }`}
        >
          {guard.hasError
            ? isEs
              ? 'No se pudo cargar la suma. Pulse "Cambiar" para reintentar.'
              : 'Could not load the math check. Click "New" to retry.'
            : guard.isReady
            ? isEs
              ? 'Verificación lista — puede enviar su solicitud.'
              : 'Verification ready — you can submit your request.'
            : isEs
            ? 'Escriba el resultado de la suma (ej. 2 + 2 = 4) para bloquear robots.'
            : 'Type the sum shown above (e.g. 2 + 2 = 4) to block automated bots.'}
        </p>
      </div>
    </>
  );
};
