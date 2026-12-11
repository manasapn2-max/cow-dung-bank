import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Loader2,
  MapPin,
  MessageSquare,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  signInWithApple,
  signInWithGoogle,
  signOutUser,
} from '../firebase';
import type {
  RegistrationCreatedResponse,
  ResourceType,
  SmsApiResponse,
} from '../types/biomass';
import {
  COUNTRY_CODES,
  E164_PHONE_REGEX,
  EMAIL_REGEX,
  formatE164Phone,
} from '../utils/biomass';

interface RegistrationFlowProps {
  currentUser: User | null;
  onTrackRef: (publicRef: string) => void;
}

type Step = 'register' | 'biomass' | 'confirmed';

export function RegistrationFlow({ currentUser, onTrackRef }: RegistrationFlowProps) {
  const [step, setStep] = useState<Step>('register');

  // Step 1: Farmer details
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [countryCode, setCountryCode] = useState('+91');
  const [localPhone, setLocalPhone] = useState('');
  const [authLoading, setAuthLoading] = useState<'google' | 'apple' | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [step1Error, setStep1Error] = useState<string | null>(null);

  // Step 2: Biomass details
  const [resourceType, setResourceType] = useState<ResourceType>('Cow Dung');
  const [estimatedKg, setEstimatedKg] = useState('150');
  const [address, setAddress] = useState('');
  const [latitude, setLatitude] = useState<number>(0);
  const [longitude, setLongitude] = useState<number>(0);
  const [hasGps, setHasGps] = useState(false);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [gpsNotice, setGpsNotice] = useState<string | null>(null);
  const [bioSlurryReturn, setBioSlurryReturn] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [step2Error, setStep2Error] = useState<string | null>(null);

  // Step 3: Confirmation (Unique ID is NEVER returned or shown on screen)
  const [submitted, setSubmitted] = useState<RegistrationCreatedResponse | null>(null);
  const [resendingSms, setResendingSms] = useState(false);
  const [resendFeedback, setResendFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (currentUser) {
      if (!fullName && currentUser.displayName) {
        setFullName(currentUser.displayName);
      }
      if (!email && currentUser.email) {
        setEmail(currentUser.email);
      }
    }
  }, [currentUser, fullName, email]);

  const handleSocialSignIn = async (provider: 'google' | 'apple') => {
    setAuthNotice(null);
    setStep1Error(null);
    setAuthLoading(provider);
    try {
      const user = provider === 'google' ? await signInWithGoogle() : await signInWithApple();
      if (user.displayName) setFullName(user.displayName);
      if (user.email) setEmail(user.email);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/popup-closed-by-user') {
        setAuthNotice('Sign-in popup was closed before completing.');
      } else if (
        provider === 'apple' &&
        (code === 'auth/operation-not-allowed' || code === 'auth/unauthorized-domain')
      ) {
        setAuthNotice(
          'Apple Sign-In requires enabling the Apple provider in Firebase Console (Authentication → Sign-in method → Apple). You can continue with Google or enter your details below.'
        );
      } else {
        setAuthNotice(
          err instanceof Error ? err.message : 'Unable to complete sign-in. You can enter your details below.'
        );
      }
    } finally {
      setAuthLoading(null);
    }
  };

  const handleStep1Submit = (e: React.FormEvent) => {
    e.preventDefault();
    setStep1Error(null);

    const trimmedName = fullName.trim();
    const trimmedEmail = email.trim();
    const e164Phone = formatE164Phone(countryCode, localPhone);

    if (trimmedName.length < 2 || trimmedName.length > 120) {
      setStep1Error('Please enter your full name (2–120 characters).');
      return;
    }
    if (!EMAIL_REGEX.test(trimmedEmail) || trimmedEmail.length > 160) {
      setStep1Error('Please enter a valid email address.');
      return;
    }
    if (!E164_PHONE_REGEX.test(e164Phone)) {
      setStep1Error(
        'Please enter a valid mobile number (e.g. 9876543210 or +919876543210).'
      );
      return;
    }

    setStep('biomass');
  };

  const handleCaptureGps = () => {
    setGpsNotice(null);
    if (!('geolocation' in navigator)) {
      setGpsNotice('GPS geolocation is not supported in this browser. Enter your farm address manually.');
      return;
    }
    setGpsLoading(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = Number(position.coords.latitude.toFixed(6));
        const lng = Number(position.coords.longitude.toFixed(6));
        setLatitude(lat);
        setLongitude(lng);
        setHasGps(true);
        if (!address.trim()) {
          setAddress(`GPS Farm Coordinates (${lat.toFixed(4)}, ${lng.toFixed(4)})`);
        }
        setGpsLoading(false);
      },
      (err) => {
        setGpsLoading(false);
        setGpsNotice(
          err.code === err.PERMISSION_DENIED
            ? 'Location permission was declined. Please type your village or farm address.'
            : 'Unable to fetch GPS signal. Please enter your farm address manually.'
        );
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const handleBiomassSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStep2Error(null);

    const qty = Number(estimatedKg);
    const trimmedAddress = address.trim();

    if (!Number.isFinite(qty) || qty <= 0 || qty > 100000) {
      setStep2Error('Estimated quantity must be between 1 and 100,000 kg.');
      return;
    }
    if (trimmedAddress.length < 3 || trimmedAddress.length > 300) {
      setStep2Error('Please provide your farm address or capture GPS location.');
      return;
    }

    const e164Phone = formatE164Phone(countryCode, localPhone);
    setSubmitting(true);
    try {
      const resp = await fetch('/api/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: fullName.trim().slice(0, 120),
          email: email.trim().slice(0, 160),
          phone: e164Phone,
          resourceType,
          estimatedKg: qty,
          address: trimmedAddress,
          latitude: hasGps ? latitude : 0,
          longitude: hasGps ? longitude : 0,
          hasGps,
          bioSlurryReturn,
          ownerUid: currentUser?.uid || '',
        }),
      });

      const data = (await resp.json()) as RegistrationCreatedResponse & { error?: string };
      if (!resp.ok) {
        setStep2Error(data.error || 'Failed to save registration.');
        return;
      }

      setSubmitted(data);
      setResendFeedback(null);
      setStep('confirmed');
    } catch (err) {
      setStep2Error(
        err instanceof Error ? err.message : 'Network error submitting registration.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendSms = async () => {
    if (!submitted || resendingSms) return;
    setResendingSms(true);
    setResendFeedback(null);
    try {
      const resp = await fetch('/api/send-sms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          publicRef: submitted.publicRef,
          type: 'registration',
        }),
      });
      const smsRes = (await resp.json()) as SmsApiResponse;
      setSubmitted((prev) =>
        prev
          ? {
              ...prev,
              smsStatus: smsRes.status,
              smsProvider: smsRes.provider ?? '',
              smsMessageId: smsRes.messageId || '',
              smsError: smsRes.error || '',
              envCheck: smsRes.envCheck,
            }
          : null
      );
      const timeStr = new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      if (smsRes.success) {
        const providerName =
          smsRes.provider === 'twilio-verify'
            ? 'Twilio Verify'
            : smsRes.provider === 'twilio'
            ? 'Twilio'
            : smsRes.provider === 'fast2sms'
            ? 'Fast2SMS'
            : 'SMS gateway';
        setResendFeedback(`Verification SMS delivered via ${providerName} at ${timeStr}.`);
      } else {
        setResendFeedback(`Retry attempted at ${timeStr}.`);
      }
    } catch (err) {
      setSubmitted((prev) =>
        prev
          ? {
              ...prev,
              smsStatus: 'Failed',
              smsError: err instanceof Error ? err.message : 'Network error resending SMS.',
            }
          : null
      );
    } finally {
      setResendingSms(false);
    }
  };

  const handleReset = () => {
    setStep('register');
    setSubmitted(null);
    setStep1Error(null);
    setStep2Error(null);
    setEstimatedKg('150');
    setBioSlurryReturn(true);
  };

  const e164Preview = formatE164Phone(countryCode, localPhone);

  return (
    <div className="bg-white border border-stone-200 rounded-2xl p-6 sm:p-8 shadow-xs">
      {step !== 'confirmed' && (
        <div className="flex items-center justify-between gap-4 pb-6 mb-6 border-b border-stone-200/80">
          <div>
            <p className="text-xs font-medium text-[#1B4332]/70">
              {step === 'register' ? 'Step 1 of 2' : 'Step 2 of 2'}
            </p>
            <h2 className="text-xl font-bold text-[#1B4332] mt-0.5">
              {step === 'register'
                ? 'Farmer Registration'
                : 'Biomass & Farm Location'}
            </h2>
          </div>
          <div className="flex items-center gap-1.5" aria-hidden="true">
            <span className="h-1.5 w-8 rounded-full bg-[#1B4332]" />
            <span
              className={`h-1.5 w-8 rounded-full transition-colors ${
                step === 'biomass' ? 'bg-[#1B4332]' : 'bg-stone-200'
              }`}
            />
          </div>
        </div>
      )}

      {/* STEP 1: REGISTRATION FORM */}
      {step === 'register' && (
        <div className="space-y-5">
          {currentUser ? (
            <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-[#52B788]/10 border border-[#52B788]/30">
              <div className="min-w-0">
                <p className="text-xs font-medium text-[#1B4332]">
                  Signed in account
                </p>
                <p className="text-sm font-medium text-[#1F2937] truncate">
                  {currentUser.email || currentUser.displayName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => signOutUser()}
                className="text-xs font-medium text-[#1B4332] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                Switch account
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                disabled={authLoading !== null}
                onClick={() => handleSocialSignIn('google')}
                className="flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl border border-stone-200 bg-white hover:bg-stone-50 text-sm font-medium text-[#1F2937] transition-colors disabled:opacity-60 cursor-pointer min-h-[44px]"
              >
                {authLoading === 'google' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                    />
                  </svg>
                )}
                <span className="whitespace-nowrap">Continue with Google</span>
              </button>

              <button
                type="button"
                disabled={authLoading !== null}
                onClick={() => handleSocialSignIn('apple')}
                className="flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl border border-stone-200 bg-white hover:bg-stone-50 text-sm font-medium text-[#1F2937] transition-colors disabled:opacity-60 cursor-pointer min-h-[44px]"
              >
                {authLoading === 'apple' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <svg className="w-4 h-4 shrink-0 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43Zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45Z" />
                  </svg>
                )}
                <span className="whitespace-nowrap">Continue with Apple</span>
              </button>
            </div>
          )}

          {authNotice && (
            <p className="text-xs text-[#92400E] bg-[#D4A373]/15 border border-[#D4A373]/40 rounded-xl px-3.5 py-2.5">
              {authNotice}
            </p>
          )}

          <div className="relative flex items-center py-1">
            <div className="flex-grow border-t border-stone-200" />
            <span className="mx-3 text-xs text-[#1F2937]/50 shrink-0">
              Farmer contact details
            </span>
            <div className="flex-grow border-t border-stone-200" />
          </div>

          <form onSubmit={handleStep1Submit} className="space-y-4">
            <div>
              <label
                htmlFor="reg-fullname"
                className="block text-sm font-medium text-[#1F2937] mb-1.5"
              >
                Full Name
              </label>
              <input
                id="reg-fullname"
                type="text"
                required
                maxLength={120}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Rajesh Kumar Patel"
                className="w-full px-3.5 py-2.5 rounded-xl border border-stone-300 bg-[#FAF9F6]/50 text-sm text-[#1F2937] placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332]"
              />
            </div>

            <div>
              <label
                htmlFor="reg-email"
                className="block text-sm font-medium text-[#1F2937] mb-1.5"
              >
                Email ID
              </label>
              <input
                id="reg-email"
                type="email"
                required
                maxLength={160}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="farmer@example.com"
                className="w-full px-3.5 py-2.5 rounded-xl border border-stone-300 bg-[#FAF9F6]/50 text-sm text-[#1F2937] placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332]"
              />
            </div>

            <div>
              <label
                htmlFor="reg-phone"
                className="block text-sm font-medium text-[#1F2937] mb-1.5"
              >
                Phone Number (OTP sent here by SMS)
              </label>
              <div className="flex gap-2">
                <select
                  aria-label="Country code"
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value)}
                  className="px-3 py-2.5 rounded-xl border border-stone-300 bg-[#FAF9F6]/50 text-sm text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332] shrink-0"
                >
                  {COUNTRY_CODES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.label}
                    </option>
                  ))}
                </select>
                <input
                  id="reg-phone"
                  type="tel"
                  required
                  inputMode="numeric"
                  value={localPhone}
                  onChange={(e) => setLocalPhone(e.target.value)}
                  placeholder="9876543210"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-stone-300 bg-[#FAF9F6]/50 text-sm font-mono tabular-nums text-[#1F2937] placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332]"
                />
              </div>
              {localPhone.trim().length > 0 && (
                <p className="mt-1.5 text-xs text-[#1F2937]/60 font-mono tabular-nums">
                  E.164 format: {e164Preview}{' '}
                  {E164_PHONE_REGEX.test(e164Preview) ? '· Valid' : '· Enter 7–14 digits'}
                </p>
              )}
            </div>

            {step1Error && (
              <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
                {step1Error}
              </p>
            )}

            <button
              type="submit"
              className="w-full flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#1B4332] hover:bg-[#153527] text-white text-sm font-semibold transition-colors cursor-pointer min-h-[44px]"
            >
              <span>Continue to Biomass Details</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>
      )}

      {/* STEP 2: BIOMASS DETAILS */}
      {step === 'biomass' && (
        <form onSubmit={handleBiomassSubmit} className="space-y-5">
          <div>
            <span className="block text-sm font-medium text-[#1F2937] mb-2">
              Resource Type
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {(['Cow Dung', 'Agricultural Residue', 'Both'] as ResourceType[]).map(
                (type) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setResourceType(type)}
                    className={`px-3.5 py-2.5 rounded-xl text-sm font-medium border transition-colors cursor-pointer min-h-[44px] ${
                      resourceType === type
                        ? 'bg-[#1B4332] text-white border-[#1B4332]'
                        : 'bg-[#FAF9F6] text-[#1F2937] border-stone-200 hover:border-[#52B788]'
                    }`}
                  >
                    {type}
                  </button>
                )
              )}
            </div>
          </div>

          <div>
            <label
              htmlFor="bio-qty"
              className="block text-sm font-medium text-[#1F2937] mb-1.5"
            >
              Estimated Quantity (kg)
            </label>
            <input
              id="bio-qty"
              type="number"
              required
              min={1}
              max={100000}
              step="any"
              value={estimatedKg}
              onChange={(e) => setEstimatedKg(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-stone-300 bg-[#FAF9F6]/50 text-sm font-mono tabular-nums text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332]"
            />
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label
                htmlFor="bio-address"
                className="block text-sm font-medium text-[#1F2937]"
              >
                Farm Location
              </label>
              <button
                type="button"
                onClick={handleCaptureGps}
                disabled={gpsLoading}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1B4332] hover:text-[#52B788] transition-colors cursor-pointer disabled:opacity-60"
              >
                {gpsLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <MapPin className="w-3.5 h-3.5" />
                )}
                <span>Use My Current GPS Location</span>
              </button>
            </div>
            <input
              id="bio-address"
              type="text"
              required
              maxLength={300}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Village, Taluka, District or landmark"
              className="w-full px-3.5 py-2.5 rounded-xl border border-stone-300 bg-[#FAF9F6]/50 text-sm text-[#1F2937] placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332]"
            />
            {hasGps && (
              <p className="mt-1.5 text-xs text-[#1B4332] font-mono tabular-nums">
                GPS captured: {latitude.toFixed(5)}, {longitude.toFixed(5)}
              </p>
            )}
            {gpsNotice && (
              <p className="mt-1.5 text-xs text-[#92400E]">{gpsNotice}</p>
            )}
          </div>

          <div className="flex items-center justify-between gap-4 p-4 rounded-xl bg-[#FAF9F6] border border-stone-200">
            <div>
              <p className="text-sm font-medium text-[#1F2937]">
                Bio-Slurry Return Option
              </p>
              <p className="text-xs text-[#1F2937]/70 mt-0.5">
                I would like processed bio-slurry returned for my farm
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={bioSlurryReturn}
              aria-label="I would like processed bio-slurry returned for my farm"
              onClick={() => setBioSlurryReturn((prev) => !prev)}
              className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                bioSlurryReturn ? 'bg-[#1B4332]' : 'bg-stone-300'
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                  bioSlurryReturn ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {step2Error && (
            <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5">
              {step2Error}
            </p>
          )}

          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => setStep('register')}
              disabled={submitting}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-3 rounded-xl border border-stone-300 text-sm font-medium text-[#1F2937] hover:bg-stone-100 transition-colors cursor-pointer min-h-[44px]"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#1B4332] hover:bg-[#153527] text-white text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer min-h-[44px]"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Saving & Dispatching SMS...</span>
                </>
              ) : (
                <span>Submit Registration</span>
              )}
            </button>
          </div>
        </form>
      )}

      {/* STEP 3: CONFIRMATION CARD (Unique ID intentionally hidden from screen) */}
      {step === 'confirmed' && submitted && (
        <div className="space-y-6">
          <div
            className={`p-5 rounded-2xl border space-y-2 ${
              submitted.smsStatus === 'Sent'
                ? 'bg-[#52B788]/10 border-[#52B788]/30'
                : 'bg-[#D4A373]/15 border-[#D4A373]/40'
            }`}
          >
            <div
              className={`flex items-center gap-2.5 ${
                submitted.smsStatus === 'Sent' ? 'text-[#1B4332]' : 'text-[#92400E]'
              }`}
            >
              {submitted.smsStatus === 'Sent' ? (
                <CheckCircle2 className="w-6 h-6 shrink-0" />
              ) : (
                <AlertTriangle className="w-6 h-6 shrink-0" />
              )}
              <h3 className="text-xl font-bold">
                {submitted.smsStatus === 'Sent'
                  ? 'Registration Submitted!'
                  : 'Registration Saved — SMS Not Delivered'}
              </h3>
            </div>
            <p className="text-sm text-[#1F2937]/85 leading-relaxed">
              {submitted.smsStatus === 'Sent' ? (
                <>
                  A one-time verification code has been sent by SMS to{' '}
                  <span className="font-mono font-semibold text-[#1B4332]">
                    {submitted.maskedPhone}
                  </span>
                  . Please provide this code to the admin/collection team to verify your
                  registration.
                </>
              ) : (
                <>
                  Your registration was saved, but Twilio could not deliver the verification
                  code to{' '}
                  <span className="font-mono font-semibold text-[#92400E]">
                    {submitted.maskedPhone}
                  </span>
                  . Resolve the SMS issue below, then resend the code.
                </>
              )}
            </p>
          </div>

          {/* Live SMS Delivery Log */}
          <div className="p-4 rounded-xl border border-stone-200 bg-white space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-medium text-[#1F2937]">
                <MessageSquare className="w-4 h-4 text-[#1B4332]" />
                <span>SMS Delivery Status ({submitted.maskedPhone})</span>
              </div>
              <span
                className={`text-sm font-semibold flex items-center gap-1.5 ${
                  submitted.smsStatus === 'Sent'
                    ? 'text-[#1B4332]'
                    : 'text-[#B45309]'
                }`}
              >
                {submitted.smsStatus === 'Sent' ? (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Sent</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-4 h-4" />
                    <span>Failed</span>
                  </>
                )}
              </span>
            </div>

            {submitted.smsStatus === 'Sent' && submitted.smsMessageId && (
              <div className="text-xs text-[#1B4332] bg-[#52B788]/10 border border-[#52B788]/30 rounded-lg px-3.5 py-2 flex items-center justify-between gap-2">
                <span className="font-medium">
                  {submitted.smsProvider === 'twilio-verify'
                    ? 'Twilio Verification SID'
                    : submitted.smsProvider === 'twilio'
                    ? 'Twilio Message SID'
                    : 'Gateway Message ID'}
                </span>
                <span className="font-mono font-semibold select-all">
                  {submitted.smsMessageId}
                </span>
              </div>
            )}

            {submitted.smsStatus === 'Failed' && submitted.smsError && (
              <div className="text-xs text-[#92400E] bg-[#D4A373]/15 rounded-lg px-3.5 py-2.5 space-y-2 break-words">
                <p className="font-semibold">
                  {submitted.smsProvider === 'twilio-verify'
                    ? 'Twilio Verify Error:'
                    : submitted.smsProvider === 'twilio'
                    ? 'Twilio Delivery Error:'
                    : submitted.smsProvider === 'fast2sms'
                    ? 'Fast2SMS Delivery Error:'
                    : 'SMS Configuration Needed:'}
                </p>
                <p>{submitted.smsError}</p>
                {submitted.smsProvider === 'twilio-verify' &&
                  /21608/i.test(submitted.smsError) && (
                    <p className="text-[#1F2937]/80 pt-1 border-t border-[#D4A373]/30">
                      This Twilio trial account can send verification codes only to recipient
                      numbers verified in Twilio. Verify this phone number in the Twilio
                      Console, or upgrade the account, then click{' '}
                      <span className="font-semibold">Resend verification OTP</span>.
                    </p>
                  )}
                {(submitted.smsProvider === 'twilio' ||
                  submitted.smsProvider === 'twilio-verify') &&
                  /572002|572006/i.test(submitted.smsError) && (
                    <p className="text-[#1F2937]/80 pt-1 border-t border-[#D4A373]/30">
                      Check that India (+91) is enabled in Twilio Verify / Messaging Geo
                      Permissions, then click{' '}
                      <span className="font-semibold">Resend verification OTP</span>.
                    </p>
                  )}
                {!submitted.smsProvider && submitted.envCheck && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1 border-t border-[#D4A373]/30">
                    {Object.entries(submitted.envCheck).map(([varName, state]) => (
                      <div
                        key={varName}
                        className="flex items-center justify-between gap-2 bg-white/70 rounded px-2 py-1 font-mono text-[11px]"
                      >
                        <span className="text-[#1F2937] truncate">{varName}</span>
                        <span
                          className={`font-semibold shrink-0 ${
                            state === 'Present' ? 'text-[#1B4332]' : 'text-[#B45309]'
                          }`}
                        >
                          {state}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {resendFeedback && (
              <p className="text-xs text-[#1B4332] font-medium">
                {resendFeedback}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="text-xs text-[#1F2937]/65">
                {submitted.estimatedKg} kg · {submitted.resourceType} · {submitted.clusterName}
              </span>
              <button
                type="button"
                onClick={handleResendSms}
                disabled={resendingSms}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1B4332] hover:text-[#52B788] transition-colors disabled:opacity-60 cursor-pointer"
              >
                {resendingSms ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>
                  {resendingSms ? 'Sending OTP...' : 'Resend verification OTP'}
                </span>
              </button>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={() => onTrackRef(submitted.publicRef)}
              className="flex-1 inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#1B4332] hover:bg-[#153527] text-white text-sm font-semibold transition-colors cursor-pointer min-h-[44px]"
            >
              <span>Track Live Status</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="px-5 py-3 rounded-xl border border-stone-300 text-sm font-medium text-[#1F2937] hover:bg-stone-100 transition-colors cursor-pointer min-h-[44px]"
            >
              Register Another
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
