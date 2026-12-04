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
  // Yield briefly every 500 iterations so the main thread stays responsive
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
}

export interface BotGuardPayload {
  botField: string;
  website: string;
  faxNumber: string;
  formToken: string;
  powSolution: string;
  humanVerified: boolean;
}

export interface FormBotGuardState {
  isVerified: boolean;
  isVerifying: boolean;
  isLoadingToken: boolean;
  hasError: boolean;
  honeypotWebsite: string;
  honeypotFax: string;
  setHoneypotWebsite: (val: string) => void;
  setHoneypotFax: (val: string) => void;
  checkboxRef: React.RefObject<HTMLInputElement | null>;
  verifyHuman: (isTrustedEvent: boolean) => Promise<void>;
  refreshChallenge: () => Promise<void>;
  getGuardPayload: () => BotGuardPayload;
  validateBeforeSubmit: (isEs?: boolean) => string | null;
}

export function useFormBotGuard(enabled = true): FormBotGuardState {
  const [challenge, setChallenge] = useState<ChallengeData | null>(null);
  const [powSolution, setPowSolution] = useState<string>('');
  const [isVerified, setIsVerified] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isLoadingToken, setIsLoadingToken] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [honeypotWebsite, setHoneypotWebsite] = useState('');
  const [honeypotFax, setHoneypotFax] = useState('');

  const checkboxRef = useRef<HTMLInputElement | null>(null);

  const refreshChallenge = useCallback(async () => {
    setIsVerified(false);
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
      if (data?.success && data.token && data.nonce) {
        setChallenge({
          token: data.token,
          nonce: data.nonce,
          difficulty: Number(data.difficulty) || 3,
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

  const verifyHuman = useCallback(
    async (isTrustedEvent: boolean) => {
      // Ignore synthetic script-triggered clicks
      if (!isTrustedEvent) {
        return;
      }

      if (isVerified || isVerifying) return;

      let activeChallenge = challenge;
      if (!activeChallenge) {
        setIsLoadingToken(true);
        try {
          const res = await fetch('/api/form-token', {
            method: 'GET',
            cache: 'no-store',
            credentials: 'same-origin',
          });
          const data = await res.json();
          if (res.ok && data?.success && data.token && data.nonce) {
            activeChallenge = {
              token: data.token,
              nonce: data.nonce,
              difficulty: Number(data.difficulty) || 3,
            };
            setChallenge(activeChallenge);
          }
        } catch {
          setHasError(true);
          setIsLoadingToken(false);
          return;
        }
        setIsLoadingToken(false);
      }

      if (!activeChallenge) {
        setHasError(true);
        return;
      }

      setIsVerifying(true);
      setHasError(false);
      try {
        const solution = await solveProofOfWork(
          activeChallenge.nonce,
          activeChallenge.difficulty
        );
        setPowSolution(String(solution));
        setIsVerified(true);
      } catch {
        setHasError(true);
        setIsVerified(false);
      } finally {
        setIsVerifying(false);
      }
    },
    [challenge, isVerified, isVerifying]
  );

  const getGuardPayload = useCallback(
    (): BotGuardPayload => ({
      botField: honeypotWebsite || honeypotFax,
      website: honeypotWebsite,
      faxNumber: honeypotFax,
      formToken: challenge?.token || '',
      powSolution,
      humanVerified: isVerified,
    }),
    [challenge, honeypotFax, honeypotWebsite, isVerified, powSolution]
  );

  const validateBeforeSubmit = useCallback(
    (isEs = false): string | null => {
      if (!isVerified || !challenge?.token || !powSolution) {
        checkboxRef.current?.focus();
        return isEs
          ? 'Por favor marque la casilla de verificación humana ("No soy un robot") antes de enviar.'
          : 'Please check the human verification box ("I am not a robot") before submitting.';
      }
      return null;
    },
    [challenge, isVerified, powSolution]
  );

  return {
    isVerified,
    isVerifying,
    isLoadingToken,
    hasError,
    honeypotWebsite,
    honeypotFax,
    setHoneypotWebsite,
    setHoneypotFax,
    checkboxRef,
    verifyHuman,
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
  const checkboxId = useId();
  const statusId = useId();
  const hpWebsiteId = useId();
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

      {/* Accessible Human Verification Widget */}
      <div
        className={`rounded-xl border transition-all ${
          guard.isVerified
            ? 'border-emerald-300 bg-emerald-50/70'
            : guard.hasError
            ? 'border-red-300 bg-red-50/70'
            : 'border-slate-200 bg-slate-50/80 hover:border-[#062F57]/40'
        } ${compact ? 'px-3.5 py-2.5' : 'px-4 py-3'}`}
      >
        <div className="flex items-center justify-between gap-3">
          <label
            htmlFor={checkboxId}
            className="flex items-center gap-3 cursor-pointer select-none min-h-[36px] flex-1"
          >
            <input
              ref={guard.checkboxRef}
              id={checkboxId}
              type="checkbox"
              checked={guard.isVerified}
              disabled={guard.isVerifying || guard.isVerified}
              aria-describedby={statusId}
              onChange={(e) => {
                if (e.target.checked) {
                  void guard.verifyHuman(e.nativeEvent.isTrusted);
                }
              }}
              className="h-5 w-5 rounded border-slate-300 text-[#062F57] accent-[#062F57] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#062F57] cursor-pointer disabled:cursor-default shrink-0"
            />
            <span className="flex flex-col">
              <span className="text-xs font-bold text-[#0F172A] leading-tight">
                {guard.isVerifying
                  ? isEs
                    ? 'Verificando...'
                    : 'Verifying...'
                  : guard.isVerified
                  ? isEs
                    ? 'Verificado — No soy un robot'
                    : 'Verified — I am not a robot'
                  : isEs
                  ? 'No soy un robot (Verificación humana) *'
                  : 'I am not a robot (Human verification) *'}
              </span>
              <span
                id={statusId}
                aria-live="polite"
                className={`text-[10px] font-medium mt-0.5 ${
                  guard.isVerified
                    ? 'text-emerald-700'
                    : guard.hasError
                    ? 'text-red-600'
                    : 'text-slate-500'
                }`}
              >
                {guard.hasError
                  ? isEs
                    ? 'No se pudo cargar la verificación. Pulse reintentar.'
                    : 'Verification could not initialize. Click retry.'
                  : guard.isVerified
                  ? isEs
                    ? 'Protección anti-spam confirmada'
                    : 'Anti-spam protection confirmed'
                  : isEs
                  ? 'Protege este formulario contra envíos automáticos'
                  : 'Protects this form against automated spam bots'}
              </span>
            </span>
          </label>

          <div className="flex items-center gap-1.5 shrink-0">
            {guard.isVerifying || guard.isLoadingToken ? (
              <Loader2 className="size-5 text-[#062F57] animate-spin" aria-hidden="true" />
            ) : guard.isVerified ? (
              <CheckCircle2 className="size-5 text-emerald-600" aria-hidden="true" />
            ) : guard.hasError ? (
              <button
                type="button"
                onClick={() => void guard.refreshChallenge()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-red-200 text-[10px] font-bold uppercase tracking-wider text-red-700 hover:bg-red-50 cursor-pointer"
              >
                <RefreshCw className="size-3" />
                {isEs ? 'Reintentar' : 'Retry'}
              </button>
            ) : (
              <ShieldCheck className="size-5 text-[#062F57]/70" aria-hidden="true" />
            )}
          </div>
        </div>
      </div>
    </>
  );
};
