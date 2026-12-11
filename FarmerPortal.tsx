import type { User } from 'firebase/auth';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Loader2,
  Search,
  Truck,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type {
  ClusterAggregate,
  PublicTrackingRecord,
} from '../types/biomass';
import {
  COUNTRY_CODES,
  E164_PHONE_REGEX,
  formatE164Phone,
  formatIsoTimestamp,
  PIPELINE_STAGES,
  STAGE_DESCRIPTIONS,
  UNIQUE_ID_REGEX,
} from '../utils/biomass';

interface FarmerPortalProps {
  initialRef?: string;
  currentUser: User | null;
  authReady: boolean;
}

interface TrackResponse {
  tracking: PublicTrackingRecord;
  cluster: ClusterAggregate | null;
  error?: string;
}

interface BatchSummary {
  publicRef: string;
  resourceType: string;
  estimatedKg: number;
  status: string;
  isVerified: boolean;
  createdAt: string;
}

export function FarmerPortal({
  initialRef,
  currentUser,
  authReady,
}: FarmerPortalProps) {
  const [lookupMode, setLookupMode] = useState<'phone' | 'id'>('phone');
  const [idInput, setIdInput] = useState('');
  const [countryCode, setCountryCode] = useState('+91');
  const [localPhone, setLocalPhone] = useState('');

  const [activeQuery, setActiveQuery] = useState<{
    type: 'ref' | 'phone' | 'id';
    value: string;
  } | null>(initialRef ? { type: 'ref', value: initialRef } : null);

  const [tracking, setTracking] = useState<PublicTrackingRecord | null>(null);
  const [cluster, setCluster] = useState<ClusterAggregate | null>(null);
  const [loading, setLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);

  const [myBatches, setMyBatches] = useState<BatchSummary[]>([]);

  useEffect(() => {
    if (initialRef) {
      setActiveQuery({ type: 'ref', value: initialRef });
      setLookupError(null);
    }
  }, [initialRef]);

  // Load signed-in user's recent batches (masked, no Unique ID exposed)
  useEffect(() => {
    if (!authReady || !currentUser) {
      setMyBatches([]);
      return;
    }
    fetch(`/api/registrations/track?ownerUid=${encodeURIComponent(currentUser.uid)}`)
      .then((r) => r.json())
      .then((data: { batches?: BatchSummary[] }) => {
        const list = data.batches || [];
        setMyBatches(list);
        if (!activeQuery && !initialRef && list.length > 0) {
          setActiveQuery({ type: 'ref', value: list[0].publicRef });
        }
      })
      .catch(() => {});
  }, [authReady, currentUser, activeQuery, initialRef]);

  const fetchTracking = useCallback(
    async (querySpec: { type: 'ref' | 'phone' | 'id'; value: string }, silent = false) => {
      if (!silent) {
        setLoading(true);
        setLookupError(null);
      }
      try {
        const param =
          querySpec.type === 'ref'
            ? `publicRef=${encodeURIComponent(querySpec.value)}`
            : querySpec.type === 'phone'
            ? `phone=${encodeURIComponent(querySpec.value)}`
            : `uniqueId=${encodeURIComponent(querySpec.value)}`;

        const resp = await fetch(`/api/registrations/track?${param}`);
        const data = (await resp.json()) as TrackResponse;
        if (!resp.ok || !data.tracking) {
          if (!silent) {
            setTracking(null);
            setCluster(null);
            setLookupError(data.error || 'No matching registration found.');
          }
          return;
        }
        setTracking(data.tracking);
        setCluster(data.cluster);
        setLookupError(null);
      } catch (err) {
        if (!silent) {
          setLookupError(
            err instanceof Error ? err.message : 'Unable to fetch live status.'
          );
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!activeQuery) {
      setTracking(null);
      return;
    }
    fetchTracking(activeQuery, false);

    const es = new EventSource('/api/events');
    es.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data) as { type?: string };
        if (msg.type === 'refresh') {
          fetchTracking(activeQuery, true);
        }
      } catch {
        // Ignore malformed ping
      }
    };

    const interval = window.setInterval(() => {
      fetchTracking(activeQuery, true);
    }, 15000);

    return () => {
      es.close();
      window.clearInterval(interval);
    };
  }, [activeQuery, fetchTracking]);

  const handleLookupSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setLookupError(null);

    if (lookupMode === 'phone') {
      const e164Phone = formatE164Phone(countryCode, localPhone);
      if (!E164_PHONE_REGEX.test(e164Phone)) {
        setLookupError('Enter a valid registered phone number.');
        return;
      }
      setActiveQuery({ type: 'phone', value: e164Phone });
      return;
    }

    const normalized = idInput.trim().toUpperCase();
    if (!UNIQUE_ID_REGEX.test(normalized)) {
      setLookupError('Enter a valid Unique ID in DCDB-XXXXXX format.');
      return;
    }
    setActiveQuery({ type: 'id', value: normalized });
  };

  const currentStageIndex = tracking
    ? Math.max(0, PIPELINE_STAGES.indexOf(tracking.status))
    : -1;

  const clusterTotal = cluster?.totalKg ?? tracking?.estimatedKg ?? 0;
  const clusterTarget = cluster?.targetKg ?? 500;
  const clusterPct = Math.min(100, Math.round((clusterTotal / clusterTarget) * 100));

  return (
    <section className="max-w-5xl mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-8">
      <div className="space-y-2">
        <h1 className="text-3xl sm:text-4xl font-bold text-[#1B4332] tracking-tight">
          Farmer Live Tracking Portal
        </h1>
        <p className="text-base text-[#1F2937]/75 max-w-2xl">
          Track your collection progress and local cluster readiness using your registered phone number or SMS verification ID.
        </p>
      </div>

      <div className="bg-white border border-stone-200 rounded-2xl p-6 sm:p-7 space-y-5">
        <div className="inline-flex p-1 rounded-xl bg-[#FAF9F6] border border-stone-200">
          <button
            type="button"
            onClick={() => {
              setLookupMode('phone');
              setLookupError(null);
            }}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
              lookupMode === 'phone'
                ? 'bg-[#1B4332] text-white'
                : 'text-[#1F2937]/75 hover:text-[#1B4332]'
            }`}
          >
            Track by Phone Number
          </button>
          <button
            type="button"
            onClick={() => {
              setLookupMode('id');
              setLookupError(null);
            }}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
              lookupMode === 'id'
                ? 'bg-[#1B4332] text-white'
                : 'text-[#1F2937]/75 hover:text-[#1B4332]'
            }`}
          >
            Track by SMS ID
          </button>
        </div>

        <form onSubmit={handleLookupSubmit} className="flex flex-col sm:flex-row gap-3">
          {lookupMode === 'phone' ? (
            <div className="flex-1 flex gap-2">
              <select
                aria-label="Country code"
                value={countryCode}
                onChange={(e) => setCountryCode(e.target.value)}
                className="px-3 py-3 rounded-xl border border-stone-300 bg-[#FAF9F6]/50 text-sm text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332] shrink-0"
              >
                {COUNTRY_CODES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
              <input
                type="tel"
                inputMode="numeric"
                value={localPhone}
                onChange={(e) => setLocalPhone(e.target.value)}
                placeholder="Registered phone number"
                aria-label="Registered phone number"
                className="flex-1 px-4 py-3 rounded-xl border border-stone-300 bg-[#FAF9F6]/50 text-sm font-mono tabular-nums text-[#1F2937] placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332]"
              />
            </div>
          ) : (
            <input
              type="text"
              value={idInput}
              onChange={(e) => setIdInput(e.target.value.toUpperCase())}
              placeholder="Enter SMS ID (e.g. DCDB-XXXXXX)"
              aria-label="Unique Tracking ID from SMS"
              className="flex-1 px-4 py-3 rounded-xl border border-stone-300 bg-[#FAF9F6]/50 text-sm font-mono tabular-nums uppercase text-[#1F2937] placeholder:text-stone-400 focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332]"
            />
          )}
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-[#1B4332] hover:bg-[#153527] text-white text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer shrink-0 min-h-[44px]"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Search className="w-4 h-4" />
            )}
            <span>Track Live</span>
          </button>
        </form>

        {lookupError && (
          <div role="alert" className="flex items-start gap-2.5 text-sm text-[#92400E] bg-[#D4A373]/15 border border-[#D4A373]/40 rounded-xl px-4 py-3">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{lookupError}</span>
          </div>
        )}

        {currentUser && myBatches.length > 0 && (
          <div className="pt-3 border-t border-stone-200/80">
            <p className="text-xs font-medium text-[#1F2937]/60 mb-2">
              Your registered batches ({currentUser.email})
            </p>
            <div className="flex flex-wrap gap-2">
              {myBatches.map((batch) => (
                <button
                  key={batch.publicRef}
                  type="button"
                  onClick={() => setActiveQuery({ type: 'ref', value: batch.publicRef })}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-medium tabular-nums transition-colors cursor-pointer ${
                    tracking?.publicRef === batch.publicRef
                      ? 'border-[#1B4332] bg-[#1B4332]/10 text-[#1B4332] font-semibold'
                      : 'border-stone-200 bg-[#FAF9F6] text-[#1F2937] hover:border-[#52B788]'
                  }`}
                >
                  {batch.resourceType} · {batch.estimatedKg} kg · {batch.status}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {loading && !tracking && (
        <div className="bg-white border border-stone-200 rounded-2xl p-8 flex items-center justify-center gap-3 text-sm text-[#1F2937]/70">
          <Loader2 className="w-5 h-5 animate-spin text-[#1B4332]" />
          <span>Loading live tracking status...</span>
        </div>
      )}

      {tracking && (
        <div className="space-y-6">
          {/* Cluster Readiness Card */}
          <div className="bg-white border border-stone-200 rounded-2xl p-6 sm:p-7">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
              <div className="flex items-center gap-2.5">
                <Truck className="w-5 h-5 text-[#1B4332]" />
                <div>
                  <h2 className="text-base font-bold text-[#1B4332]">
                    Cluster Readiness · {cluster?.clusterName || tracking.clusterName}
                  </h2>
                  <p className="text-xs text-[#1F2937]/65">
                    Milk-run collection vehicles dispatch automatically once a local cluster reaches {clusterTarget} kg.
                  </p>
                </div>
              </div>
              <div className="text-sm font-semibold font-mono tabular-nums text-[#1B4332] shrink-0">
                {clusterTotal} / {clusterTarget} kg collected in your cluster
              </div>
            </div>

            <div className="w-full h-3 rounded-full bg-stone-200/80 overflow-hidden">
              <div
                className="h-full rounded-full bg-[#52B788] transition-all duration-300"
                style={{ width: `${clusterPct}%` }}
              />
            </div>

            <div className="flex items-center justify-between text-xs text-[#1F2937]/65 mt-2.5 tabular-nums">
              <span>
                {cluster?.submissionCount ?? 1}{' '}
                {(cluster?.submissionCount ?? 1) === 1 ? 'farm' : 'farms'} in cluster
              </span>
              <span className="font-medium text-[#1B4332]">
                {clusterTotal >= clusterTarget
                  ? 'Dispatch threshold reached (Ready for Milk-Run)'
                  : `${Math.max(0, clusterTarget - clusterTotal)} kg remaining to trigger dispatch`}
              </span>
            </div>
          </div>

          {/* 6-Stage Progress Stepper (Unique ID intentionally omitted from display) */}
          <div className="bg-white border border-stone-200 rounded-2xl p-6 sm:p-8">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 mb-8 border-b border-stone-200/80">
              <div>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-xl font-bold text-[#1B4332]">
                    {tracking.resourceType} ({tracking.estimatedKg} kg)
                  </span>
                  <span className="text-xs font-medium text-[#1F2937]/70">
                    {tracking.isVerified ? (
                      <span className="inline-flex items-center gap-1 text-[#1B4332] font-semibold">
                        <CheckCircle2 className="w-4 h-4" />
                        Verified by Hub
                      </span>
                    ) : (
                      <span>Awaiting Admin SMS Verification</span>
                    )}
                  </span>
                </div>
                <p className="text-xs text-[#1F2937]/65 mt-1.5 tabular-nums">
                  Phone {tracking.maskedPhone} ·{' '}
                  {tracking.bioSlurryReturn ? 'Bio-Slurry Return Requested' : 'Biomass Only'} ·
                  Updated {formatIsoTimestamp(tracking.updatedAt)}
                </p>
              </div>

              <div className="text-left md:text-right">
                <p className="text-xs text-[#1F2937]/60">Current Stage</p>
                <p className="text-base font-bold text-[#1B4332]">{tracking.status}</p>
              </div>
            </div>

            <ol className="grid grid-cols-1 md:grid-cols-6 gap-5 md:gap-3">
              {PIPELINE_STAGES.map((stage, idx) => {
                const isDone = idx < currentStageIndex;
                const isCurrent = idx === currentStageIndex;
                return (
                  <li
                    key={stage}
                    className="relative flex md:flex-col items-start md:items-center gap-4 md:gap-3 md:text-center"
                  >
                    {idx < PIPELINE_STAGES.length - 1 && (
                      <span
                        aria-hidden="true"
                        className={`hidden md:block absolute top-4 left-[calc(50%+20px)] w-[calc(100%-28px)] h-0.5 ${
                          isDone ? 'bg-[#1B4332]' : 'bg-stone-200'
                        }`}
                      />
                    )}

                    <div
                      className={`relative z-10 w-8 h-8 rounded-full flex items-center justify-center shrink-0 text-xs font-bold font-mono tabular-nums transition-colors ${
                        isDone
                          ? 'bg-[#1B4332] text-white'
                          : isCurrent
                          ? 'bg-[#52B788] text-white ring-4 ring-[#52B788]/25'
                          : 'bg-stone-100 text-stone-500 border border-stone-300'
                      }`}
                    >
                      {isDone ? <Check className="w-4 h-4" /> : idx + 1}
                    </div>

                    <div className="min-w-0">
                      <p
                        className={`text-sm font-semibold leading-snug ${
                          isCurrent || isDone ? 'text-[#1B4332]' : 'text-[#1F2937]/55'
                        }`}
                      >
                        {stage}
                      </p>
                      <p className="text-xs text-[#1F2937]/60 mt-1 md:hidden">
                        {STAGE_DESCRIPTIONS[stage]}
                      </p>
                    </div>
                  </li>
                );
              })}
            </ol>

            <div className="mt-8 pt-5 border-t border-stone-200/80 flex items-center justify-between gap-4 text-sm">
              <p className="text-[#1F2937]/80">
                <span className="font-semibold text-[#1B4332]">{tracking.status}:</span>{' '}
                {STAGE_DESCRIPTIONS[tracking.status]}
              </p>
              <span className="text-xs font-mono tabular-nums text-[#1F2937]/60 shrink-0">
                SMS: {tracking.smsStatus}
              </span>
            </div>
          </div>
        </div>
      )}

      {!activeQuery && !loading && !lookupError && (
        <div className="bg-white border border-stone-200 rounded-2xl p-8 sm:p-10 text-center space-y-2">
          <p className="text-base font-semibold text-[#1B4332]">
            Track your biomass batch live
          </p>
          <p className="text-sm text-[#1F2937]/70 max-w-md mx-auto">
            Look up your live collection stage and cluster progress using your registered phone number or the verification code sent to your SMS.
          </p>
        </div>
      )}
    </section>
  );
}
