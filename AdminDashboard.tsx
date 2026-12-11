import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Loader2,
  Lock,
  LogOut,
  MapPin,
  Search,
  ShieldCheck,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AdminRegistration,
  ClusterAggregate,
  TrackingStage,
} from '../types/biomass';
import {
  exportSubmissionsCsv,
  formatIsoTimestamp,
  PIPELINE_STAGES,
} from '../utils/biomass';

export function AdminDashboard() {
  // Passcode session state kept strictly in React memory
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [passcodeConfig, setPasscodeConfig] = useState<{
    configuredViaEnv: boolean;
    hasClaimedPasscode: boolean;
  } | null>(null);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [passcodeConfirm, setPasscodeConfirm] = useState('');
  const [passcodeError, setPasscodeError] = useState<string | null>(null);
  const [passcodeLoading, setPasscodeLoading] = useState(false);

  // Live backend registrations
  const [registrations, setRegistrations] = useState<AdminRegistration[]>([]);
  const [clusters, setClusters] = useState<ClusterAggregate[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Verification box state
  const [selectedPendingRow, setSelectedPendingRow] = useState<AdminRegistration | null>(null);
  const [verifyInput, setVerifyInput] = useState('');
  const [verifiedRecord, setVerifiedRecord] = useState<AdminRegistration | null>(null);
  const [verifySuccessBanner, setVerifySuccessBanner] = useState<string | null>(null);
  const [verifyLookupError, setVerifyLookupError] = useState<string | null>(null);
  const [verifyLoading, setVerifyLoading] = useState(false);

  // Status update state (unlocked only after verification)
  const [selectedStage, setSelectedStage] = useState<TrackingStage>('Pending Verification');
  const [sendSmsOnUpdate, setSendSmsOnUpdate] = useState(false);
  const [updatingStage, setUpdatingStage] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [dispatchingClusterId, setDispatchingClusterId] = useState<string | null>(null);

  // Table search & filter
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');

  useEffect(() => {
    fetch('/api/admin/auth-status')
      .then((r) => r.json())
      .then((data) => setPasscodeConfig(data))
      .catch(() =>
        setPasscodeConfig({ configuredViaEnv: false, hasClaimedPasscode: false })
      );
  }, []);

  const fetchAdminData = useCallback(
    async (silent = false) => {
      if (!adminToken) return;
      if (!silent) {
        setLoadingData(true);
        setLoadError(null);
      }
      try {
        const resp = await fetch('/api/registrations', {
          headers: { Authorization: `Bearer ${adminToken}` },
        });
        if (resp.status === 401) {
          setAdminToken(null);
          return;
        }
        const data = (await resp.json()) as {
          registrations?: AdminRegistration[];
          clusters?: ClusterAggregate[];
          error?: string;
        };
        if (!resp.ok) {
          if (!silent) setLoadError(data.error || 'Failed to load registrations.');
          return;
        }
        const list = data.registrations || [];
        setRegistrations(list);
        setClusters(data.clusters || []);
        setVerifiedRecord((prev) => {
          if (!prev) return null;
          const refreshed = list.find((r) => r.id === prev.id);
          return refreshed || prev;
        });
      } catch (err) {
        if (!silent) {
          setLoadError(
            err instanceof Error ? err.message : 'Unable to reach server.'
          );
        }
      } finally {
        if (!silent) setLoadingData(false);
      }
    },
    [adminToken]
  );

  useEffect(() => {
    if (!adminToken) {
      setRegistrations([]);
      setClusters([]);
      return;
    }
    fetchAdminData(false);

    const es = new EventSource('/api/events');
    es.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data) as { type?: string };
        if (msg.type === 'refresh') {
          fetchAdminData(true);
        }
      } catch {
        // Ignore ping parse errors
      }
    };

    const interval = window.setInterval(() => {
      fetchAdminData(true);
    }, 15000);

    return () => {
      es.close();
      window.clearInterval(interval);
    };
  }, [adminToken, fetchAdminData]);

  const handlePasscodeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasscodeError(null);

    const needsInitialSetup =
      passcodeConfig !== null &&
      !passcodeConfig.configuredViaEnv &&
      !passcodeConfig.hasClaimedPasscode;

    if (needsInitialSetup) {
      if (passcodeInput.length < 6) {
        setPasscodeError('Choose a passcode of at least 6 characters.');
        return;
      }
      if (passcodeInput !== passcodeConfirm) {
        setPasscodeError('Passcodes do not match.');
        return;
      }
    }

    setPasscodeLoading(true);
    try {
      const endpoint = needsInitialSetup
        ? '/api/admin/setup-passcode'
        : '/api/admin/login';
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: passcodeInput }),
      });
      const data = (await resp.json()) as { token?: string; error?: string };
      if (!resp.ok || !data.token) {
        setPasscodeError(data.error || 'Authentication failed.');
        return;
      }
      setAdminToken(data.token);
      setPasscodeInput('');
      setPasscodeConfirm('');
      if (needsInitialSetup) {
        setPasscodeConfig({ configuredViaEnv: false, hasClaimedPasscode: true });
      }
    } catch (err) {
      setPasscodeError(
        err instanceof Error ? err.message : 'Unable to verify passcode.'
      );
    } finally {
      setPasscodeLoading(false);
    }
  };

  const handleAdminLock = async () => {
    if (adminToken) {
      await fetch('/api/admin/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      }).catch(() => {});
    }
    setAdminToken(null);
    setVerifiedRecord(null);
  };

  const pendingRegistrations = useMemo(
    () => registrations.filter((r) => !r.isVerified),
    [registrations]
  );

  const handleVerifyUniqueId = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setVerifyLookupError(null);
    setVerifySuccessBanner(null);
    setActionFeedback(null);

    const targetRow =
      selectedPendingRow ||
      (pendingRegistrations.length === 1 ? pendingRegistrations[0] : null);

    if (!targetRow) {
      setVerifyLookupError(
        'Select a pending farmer registration from the list or table before entering their 6-digit OTP.'
      );
      return;
    }

    const code = verifyInput.trim().replace(/\s+/g, '');
    if (!/^\d{4,10}$/.test(code)) {
      setVerifiedRecord(null);
      setVerifyLookupError('Enter the 6-digit OTP received on the farmer\'s phone.');
      return;
    }

    setVerifyLoading(true);
    try {
      const resp = await fetch(`/api/registrations/${targetRow.id}/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ code }),
      });
      const data = (await resp.json()) as {
        verified?: boolean;
        verifyStatus?: string;
        registration?: AdminRegistration;
        error?: string;
      };
      if (!resp.ok || !data.verified || !data.registration) {
        setVerifiedRecord(null);
        setVerifyLookupError(data.error || 'OTP verification failed.');
        return;
      }

      setSelectedPendingRow(null);
      setVerifyInput('');
      setVerifiedRecord(data.registration);
      setSelectedStage(data.registration.status);
      setVerifySuccessBanner(
        `Approved! ${data.registration.fullName}'s profile, GPS coordinates, and stage controls (${data.registration.uniqueIdDisplay}) are now unlocked.`
      );
      await fetchAdminData(true);
    } catch (err) {
      setVerifyLookupError(
        err instanceof Error ? err.message : 'Unable to verify OTP.'
      );
    } finally {
      setVerifyLoading(false);
    }
  };

  const handleDispatchCluster = async (clusterId: string) => {
    if (!adminToken || dispatchingClusterId) return;
    setDispatchingClusterId(clusterId);
    setActionFeedback(null);
    try {
      const resp = await fetch(`/api/admin/clusters/${encodeURIComponent(clusterId)}/dispatch`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      const data = (await resp.json()) as {
        dispatched?: boolean;
        updatedStops?: number;
        error?: string;
      };
      if (!resp.ok) {
        setActionFeedback(data.error || 'Unable to schedule cluster milk-run.');
        return;
      }
      setActionFeedback(
        `Milk-run dispatched for cluster (${data.updatedStops ?? 0} verified stops scheduled).`
      );
      await fetchAdminData(true);
    } catch (err) {
      setActionFeedback(
        err instanceof Error ? err.message : 'Network error dispatching cluster.'
      );
    } finally {
      setDispatchingClusterId(null);
    }
  };

  const handleUpdateStage = async () => {
    if (!adminToken || !verifiedRecord || updatingStage) return;
    setUpdatingStage(true);
    setActionFeedback(null);

    try {
      const resp = await fetch(`/api/registrations/${verifiedRecord.id}/status`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          status: selectedStage,
          sendSms: sendSmsOnUpdate,
        }),
      });
      const data = (await resp.json()) as {
        registration?: AdminRegistration;
        smsSent?: boolean;
        smsError?: string;
        error?: string;
      };
      if (!resp.ok || !data.registration) {
        setActionFeedback(data.error || 'Failed to update stage.');
        return;
      }
      setVerifiedRecord(data.registration);
      const smsNote = sendSmsOnUpdate
        ? data.smsSent
          ? ' Live SMS status update sent.'
          : ` SMS not sent (${data.smsError || 'provider not configured'}).`
        : '';
      setActionFeedback(
        `Stage updated to "${selectedStage}" for ${data.registration.uniqueIdDisplay}.${smsNote}`
      );
      await fetchAdminData(true);
    } catch (err) {
      setActionFeedback(
        err instanceof Error ? err.message : 'Network error updating stage.'
      );
    } finally {
      setUpdatingStage(false);
    }
  };

  const summary = useMemo(() => {
    const uniqueFarmers = new Set(
      registrations.map((s) => s.phone || s.email || s.publicRef)
    ).size;
    const totalKg = registrations.reduce((sum, s) => sum + Number(s.estimatedKg || 0), 0);
    const readyClusters = clusters.filter((c) => c.readyForDispatch).length;
    const pendingVerifications = registrations.filter((s) => !s.isVerified).length;
    return { uniqueFarmers, totalKg, readyClusters, pendingVerifications };
  }, [registrations, clusters]);

  const filteredRegistrations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return registrations.filter((row) => {
      if (statusFilter !== 'ALL' && row.status !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        row.uniqueIdDisplay.toLowerCase().includes(q) ||
        row.fullName.toLowerCase().includes(q) ||
        row.phone.toLowerCase().includes(q)
      );
    });
  }, [registrations, searchQuery, statusFilter]);

  // --- ADMIN PASSCODE GATE ---
  if (!adminToken) {
    const needsInitialSetup =
      passcodeConfig !== null &&
      !passcodeConfig.configuredViaEnv &&
      !passcodeConfig.hasClaimedPasscode;

    return (
      <section className="max-w-md mx-auto px-4 sm:px-6 py-16">
        <div className="bg-white border border-stone-200 rounded-2xl p-7 sm:p-8 space-y-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#1B4332]/10 text-[#1B4332] flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-[#1B4332]">
                Admin Access Gate
              </h1>
              <p className="text-xs text-[#1F2937]/65">
                Protected hub verification & dispatch console
              </p>
            </div>
          </div>

          <form
            onSubmit={handlePasscodeSubmit}
            className="space-y-4 pt-3 border-t border-stone-200/80"
          >
            <p className="text-xs font-semibold text-[#1B4332]">
              {needsInitialSetup
                ? 'Set Initial Admin Passcode'
                : 'Enter Admin Passcode'}
            </p>
            {needsInitialSetup && (
              <p className="text-xs text-[#1F2937]/70 leading-relaxed">
                No server passcode is configured yet. Create an admin passcode (minimum 6 characters) to protect farmer verification records across all devices.
              </p>
            )}

            <input
              type="password"
              required
              value={passcodeInput}
              onChange={(e) => setPasscodeInput(e.target.value)}
              placeholder={needsInitialSetup ? 'Create admin passcode' : 'Enter passcode'}
              aria-label="Admin passcode"
              className="w-full px-3.5 py-2.5 rounded-xl border border-stone-300 bg-[#FAF9F6]/50 text-sm text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332]"
            />

            {needsInitialSetup && (
              <input
                type="password"
                required
                value={passcodeConfirm}
                onChange={(e) => setPasscodeConfirm(e.target.value)}
                placeholder="Confirm admin passcode"
                aria-label="Confirm admin passcode"
                className="w-full px-3.5 py-2.5 rounded-xl border border-stone-300 bg-[#FAF9F6]/50 text-sm text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332]"
              />
            )}

            {passcodeError && (
              <p role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                {passcodeError}
              </p>
            )}

            <button
              type="submit"
              disabled={passcodeLoading || passcodeConfig === null}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#1B4332] hover:bg-[#153527] text-white text-sm font-semibold transition-colors disabled:opacity-50 cursor-pointer min-h-[44px]"
            >
              {passcodeLoading && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {needsInitialSetup ? 'Save Passcode & Unlock' : 'Unlock Admin Console'}
              </span>
            </button>
          </form>
        </div>
      </section>
    );
  }

  // --- UNLOCKED ADMIN CONSOLE ---
  return (
    <section className="max-w-6xl mx-auto px-4 sm:px-6 py-10 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#1B4332] tracking-tight">
            Operations & Verification Console
          </h1>
          <p className="text-sm text-[#1F2937]/70 mt-1">
            Verify farmer SMS codes to unlock pickup details and update live milk-run stages.
          </p>
        </div>
        <button
          type="button"
          onClick={handleAdminLock}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 text-sm font-medium text-[#1F2937] transition-colors cursor-pointer self-start sm:self-auto"
        >
          <LogOut className="w-4 h-4" />
          <span>Lock Console</span>
        </button>
      </div>

      {/* Top 4 Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-stone-200 rounded-2xl p-5">
          <p className="text-xs font-medium text-[#1F2937]/65">
            Total Registered Farmers
          </p>
          <p className="text-2xl font-bold font-mono tabular-nums text-[#1B4332] mt-1.5">
            {summary.uniqueFarmers}
          </p>
        </div>
        <div className="bg-white border border-stone-200 rounded-2xl p-5">
          <p className="text-xs font-medium text-[#1F2937]/65">
            Total Biomass Logged (kg)
          </p>
          <p className="text-2xl font-bold font-mono tabular-nums text-[#1B4332] mt-1.5">
            {summary.totalKg.toLocaleString()}
          </p>
        </div>
        <div className="bg-white border border-stone-200 rounded-2xl p-5">
          <p className="text-xs font-medium text-[#1F2937]/65">
            Clusters Ready for Dispatch
          </p>
          <p className="text-2xl font-bold font-mono tabular-nums text-[#1B4332] mt-1.5">
            {summary.readyClusters}
          </p>
        </div>
        <div className="bg-white border border-stone-200 rounded-2xl p-5">
          <p className="text-xs font-medium text-[#1F2937]/65">
            Pending Verifications
          </p>
          <p className="text-2xl font-bold font-mono tabular-nums text-[#B45309] mt-1.5">
            {summary.pendingVerifications}
          </p>
        </div>
      </div>

      {/* Active Cluster Readiness Overview */}
      {clusters.length > 0 && (
        <div className="bg-white border border-stone-200 rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#1B4332]">
              Active Catchment Clusters ({clusters.length})
            </h2>
            <span className="text-xs text-[#1F2937]/60">
              Dispatch threshold: 500 kg per cluster
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {clusters.map((cluster) => {
              const pct = Math.min(
                100,
                Math.round((cluster.totalKg / (cluster.targetKg || 500)) * 100)
              );
              const route = cluster.milkRunRoute;
              return (
                <div
                  key={cluster.clusterId}
                  className="p-4 rounded-xl bg-[#FAF9F6] border border-stone-200/80 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-semibold text-[#1B4332] leading-snug">
                      {cluster.clusterName}
                    </p>
                    <span
                      className={`text-xs font-semibold shrink-0 ${
                        cluster.readyForDispatch ? 'text-[#1B4332]' : 'text-[#1F2937]/60'
                      }`}
                    >
                      {cluster.readyForDispatch ? 'Threshold Reached' : 'Collecting'}
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-stone-200 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#52B788] transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between text-xs text-[#1F2937]/70 font-mono tabular-nums">
                    <span>
                      {cluster.totalKg} / {cluster.targetKg} kg
                    </span>
                    <span>
                      {cluster.submissionCount}{' '}
                      {cluster.submissionCount === 1 ? 'farm' : 'farms'}
                    </span>
                  </div>

                  {cluster.readyForDispatch && route && (
                    <div className="pt-3 border-t border-stone-200/80 space-y-2.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-[#1B4332]">
                          Optimized Milk-Run Route
                        </span>
                        <span className="font-mono text-[#1F2937]/70">
                          {route.totalDistanceKm > 0
                            ? `${route.totalDistanceKm} km`
                            : `${route.stops.length} stops`}
                        </span>
                      </div>
                      <ol className="space-y-1.5 text-xs">
                        {route.stops.map((stop) => (
                          <li
                            key={stop.registrationId}
                            className="flex items-center justify-between gap-2 bg-white border border-stone-200/70 rounded-lg px-2.5 py-1.5"
                          >
                            <div className="min-w-0">
                              <span className="font-mono font-semibold text-[#1B4332] mr-1.5">
                                #{stop.stopNumber}
                              </span>
                              <span className="font-medium text-[#1F2937] truncate">
                                {stop.farmerLabel}
                              </span>
                              {stop.isVerified && stop.hasGps && stop.latitude !== null && stop.longitude !== null && (
                                <span className="block text-[11px] font-mono text-[#1F2937]/60">
                                  {stop.latitude.toFixed(4)}, {stop.longitude.toFixed(4)}
                                  {stop.distanceFromPrevKm > 0 ? ` · +${stop.distanceFromPrevKm} km` : ''}
                                </span>
                              )}
                            </div>
                            <span className="font-mono text-[#1B4332] shrink-0">
                              {stop.estimatedKg} kg
                            </span>
                          </li>
                        ))}
                      </ol>
                      <button
                        type="button"
                        onClick={() => handleDispatchCluster(cluster.clusterId)}
                        disabled={dispatchingClusterId === cluster.clusterId}
                        className="w-full py-2 px-3 rounded-lg bg-[#1B4332] hover:bg-[#153527] text-white text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        {dispatchingClusterId === cluster.clusterId
                          ? 'Scheduling Route...'
                          : `Schedule Verified Stops (${route.verifiedStopsCount})`}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Prominent SMS OTP Verification Box (Twilio Verify Check) */}
      <div className="bg-white border border-stone-200 rounded-2xl p-6 sm:p-7 space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-[#1B4332]">
              Farmer SMS OTP Verification
            </h2>
            <p className="text-xs text-[#1F2937]/65 mt-0.5">
              {selectedPendingRow
                ? `Verifying ${selectedPendingRow.fullName} (${selectedPendingRow.phone}) — enter the 6-digit SMS OTP received on their phone to unlock profile & GPS.`
                : 'Select a pending farmer registration and enter the 6-digit SMS OTP received on their phone to unlock profile details and stage controls.'}
            </p>
          </div>
          <form
            onSubmit={handleVerifyUniqueId}
            className="flex flex-col sm:flex-row gap-2 w-full lg:w-auto"
          >
            <select
              aria-label="Select pending farmer to verify"
              value={selectedPendingRow?.id ?? (pendingRegistrations.length === 1 ? pendingRegistrations[0].id : '')}
              onChange={(e) => {
                const id = Number(e.target.value);
                const found = pendingRegistrations.find((r) => r.id === id) || null;
                setSelectedPendingRow(found);
                setVerifyLookupError(null);
              }}
              className="px-3 py-2.5 rounded-xl border border-stone-300 bg-[#FAF9F6]/50 text-sm text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332]"
            >
              <option value="">
                {pendingRegistrations.length === 0
                  ? 'No pending registrations'
                  : 'Select pending farmer...'}
              </option>
              {pendingRegistrations.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.fullName} ({r.phone}) · {r.estimatedKg} kg
                </option>
              ))}
            </select>
            <input
              type="text"
              inputMode="numeric"
              maxLength={10}
              value={verifyInput}
              onChange={(e) => setVerifyInput(e.target.value.replace(/\D/g, ''))}
              placeholder="6-digit OTP"
              aria-label="Enter 6-digit SMS OTP"
              className="sm:w-36 px-3.5 py-2.5 rounded-xl border border-stone-300 bg-[#FAF9F6]/50 text-sm font-mono tabular-nums text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332]"
            />
            <button
              type="submit"
              disabled={verifyLoading}
              className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#1B4332] hover:bg-[#153527] text-white text-sm font-semibold transition-colors cursor-pointer shrink-0 min-h-[44px]"
            >
              {verifyLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ShieldCheck className="w-4 h-4" />
              )}
              <span>Verify OTP</span>
            </button>
          </form>
        </div>

        {verifyLookupError && (
          <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3 font-medium">
            {verifyLookupError}
          </p>
        )}

        {verifySuccessBanner && (
          <div className="flex items-center gap-2.5 text-sm font-semibold text-[#1B4332] bg-[#52B788]/20 border border-[#52B788] rounded-xl px-4 py-3">
            <CheckCircle2 className="w-5 h-5 shrink-0" />
            <span>{verifySuccessBanner}</span>
          </div>
        )}

        {verifiedRecord && (
          <div className="pt-5 border-t border-stone-200/80 space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5 text-sm">
              <div className="space-y-1">
                <p className="text-xs text-[#1F2937]/55">Verified Farmer Profile</p>
                <p className="font-semibold text-[#1F2937]">
                  {verifiedRecord.fullName}
                </p>
                <p className="text-xs text-[#1F2937]/75">{verifiedRecord.email}</p>
                <p className="text-xs font-mono tabular-nums text-[#1F2937]/75">
                  {verifiedRecord.phone}
                </p>
                <p className="text-xs font-mono font-bold text-[#1B4332] pt-0.5">
                  ID: {verifiedRecord.uniqueIdDisplay}
                </p>
              </div>

              <div className="space-y-1">
                <p className="text-xs text-[#1F2937]/55">Biomass & Return</p>
                <p className="font-semibold text-[#1B4332] tabular-nums">
                  {verifiedRecord.resourceType} · {verifiedRecord.estimatedKg} kg
                </p>
                <p className="text-xs text-[#1F2937]/75">
                  Bio-Slurry Return:{' '}
                  <span className="font-medium">
                    {verifiedRecord.bioSlurryReturn ? 'Requested' : 'Not requested'}
                  </span>
                </p>
                <p className="text-xs text-[#1F2937]/75">
                  SMS Delivery:{' '}
                  <span
                    className={`font-semibold ${
                      verifiedRecord.smsStatus === 'Sent'
                        ? 'text-[#1B4332]'
                        : 'text-[#B45309]'
                    }`}
                  >
                    {verifiedRecord.smsStatus}
                  </span>
                </p>
                {verifiedRecord.smsStatus === 'Failed' && verifiedRecord.smsError && (
                  <p className="text-xs text-[#92400E] break-words">
                    {verifiedRecord.smsError}
                  </p>
                )}
              </div>

              <div className="space-y-1">
                <p className="text-xs text-[#1F2937]/55">Farm Location & GPS</p>
                <p className="text-sm text-[#1F2937]">{verifiedRecord.address}</p>
                {verifiedRecord.hasGps && verifiedRecord.latitude !== null && verifiedRecord.longitude !== null ? (
                  <p className="text-xs font-mono tabular-nums text-[#1B4332] inline-flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5" />
                    {verifiedRecord.latitude.toFixed(5)}, {verifiedRecord.longitude.toFixed(5)}
                  </p>
                ) : (
                  <p className="text-xs text-[#1F2937]/55">Manual address only</p>
                )}
                <p className="text-xs text-[#1F2937]/60">
                  Cluster: {verifiedRecord.clusterName}
                </p>
              </div>
            </div>

            {/* Unlocked Live Stage Controls */}
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pt-4 border-t border-stone-200/80">
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#1B4332]">
                  <CheckCircle2 className="w-4 h-4" />
                  Verified
                </span>

                <select
                  aria-label="Update tracking stage"
                  value={selectedStage}
                  onChange={(e) => setSelectedStage(e.target.value as TrackingStage)}
                  className="px-3.5 py-2.5 rounded-xl border border-stone-300 bg-[#FAF9F6] text-sm font-medium text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332] min-h-[44px]"
                >
                  {PIPELINE_STAGES.map((stage) => (
                    <option key={stage} value={stage}>
                      {stage}
                    </option>
                  ))}
                </select>

                <label className="inline-flex items-center gap-2 text-xs text-[#1F2937]/80 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={sendSmsOnUpdate}
                    onChange={(e) => setSendSmsOnUpdate(e.target.checked)}
                    className="rounded border-stone-300 text-[#1B4332] focus:ring-[#1B4332]"
                  />
                  <span>Trigger SMS status update</span>
                </label>
              </div>

              <button
                type="button"
                disabled={updatingStage}
                onClick={handleUpdateStage}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#1B4332] hover:bg-[#153527] text-white text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer min-h-[44px]"
              >
                {updatingStage && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Update Live Stage</span>
              </button>
            </div>

            {actionFeedback && (
              <p className="text-xs font-medium text-[#1B4332] bg-[#52B788]/15 border border-[#52B788]/30 rounded-xl px-3.5 py-2.5">
                {actionFeedback}
              </p>
            )}
          </div>
        )}
      </div>

      {loadError && (
        <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
          {loadError}
        </p>
      )}

      {/* Live Submissions Table (Unverified Unique IDs are masked as DCDB-••••••) */}
      <div className="bg-white border border-stone-200 rounded-2xl overflow-hidden">
        <div className="p-5 sm:p-6 border-b border-stone-200/80 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-[#1B4332]">
              Live Submissions ({filteredRegistrations.length})
            </h2>
            <p className="text-xs text-[#1F2937]/60 mt-0.5">
              Unverified Unique IDs remain masked until verified via the farmer&apos;s SMS code.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 sm:flex-initial">
              <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search name, phone, or verified ID"
                aria-label="Search submissions"
                className="w-full sm:w-56 pl-9 pr-3 py-2 rounded-xl border border-stone-300 bg-[#FAF9F6]/60 text-sm text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332]"
              />
            </div>

            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 rounded-xl border border-stone-300 bg-[#FAF9F6]/60 text-sm text-[#1F2937] focus:outline-none focus:ring-2 focus:ring-[#1B4332]/20 focus:border-[#1B4332]"
            >
              <option value="ALL">All Stages</option>
              {PIPELINE_STAGES.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => exportSubmissionsCsv(filteredRegistrations)}
              disabled={filteredRegistrations.length === 0}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 text-sm font-medium text-[#1F2937] transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              <span>Export CSV</span>
            </button>
          </div>
        </div>

        {loadingData ? (
          <div className="p-8 flex items-center justify-center gap-2 text-sm text-[#1F2937]/65">
            <Loader2 className="w-4 h-4 animate-spin text-[#1B4332]" />
            <span>Loading submissions from database...</span>
          </div>
        ) : filteredRegistrations.length === 0 ? (
          <div className="p-10 text-center text-sm text-[#1F2937]/65">
            No farmer submissions match your current filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-stone-200 bg-[#FAF9F6] text-xs font-semibold text-[#1F2937]/70">
                  <th className="py-3 px-4">Unique ID</th>
                  <th className="py-3 px-4">Farmer</th>
                  <th className="py-3 px-4">Biomass</th>
                  <th className="py-3 px-4 text-right">Qty (kg)</th>
                  <th className="py-3 px-4">Stage</th>
                  <th className="py-3 px-4">Verification</th>
                  <th className="py-3 px-4">SMS</th>
                  <th className="py-3 px-4">Logged</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-200/70">
                {filteredRegistrations.map((row) => {
                  const isSelected =
                    verifiedRecord?.id === row.id || selectedPendingRow?.id === row.id;
                  return (
                    <tr
                      key={row.id}
                      onClick={() => {
                        setActionFeedback(null);
                        setVerifySuccessBanner(null);
                        setVerifyLookupError(null);
                        if (row.isVerified && row.uniqueId) {
                          setSelectedPendingRow(null);
                          setVerifyInput(row.uniqueId);
                          setVerifiedRecord(row);
                          setSelectedStage(row.status);
                        } else {
                          setVerifiedRecord(null);
                          setSelectedPendingRow(row);
                          setVerifyInput('');
                        }
                      }}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'bg-[#52B788]/10' : 'hover:bg-[#FAF9F6]'
                      }`}
                    >
                      <td className="py-3 px-4 font-mono tabular-nums font-semibold text-[#1B4332] whitespace-nowrap">
                        {row.uniqueIdDisplay}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-[#1F2937]">{row.fullName}</div>
                        <div className="text-xs font-mono tabular-nums text-[#1F2937]/60 flex items-center gap-1">
                          {row.contactLocked && <Lock className="w-3 h-3 text-[#B45309]" />}
                          <span>{row.phone}</span>
                          {row.contactLocked && (
                            <span className="text-[#B45309] font-sans">· Locked</span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-[#1F2937]/80 whitespace-nowrap">
                        {row.resourceType}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-[#1F2937]">
                        {row.estimatedKg}
                      </td>
                      <td className="py-3 px-4 font-medium text-[#1B4332] whitespace-nowrap">
                        {row.status}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {row.isVerified ? (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#1B4332]">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Verified
                          </span>
                        ) : (
                          <span className="text-xs text-[#1F2937]/60">Pending</span>
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {row.smsStatus === 'Sent' ? (
                          <span className="text-xs font-medium text-[#1B4332]">Sent</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#B45309]">
                            <AlertTriangle className="w-3.5 h-3.5" />
                            {row.smsStatus}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs text-[#1F2937]/60 whitespace-nowrap tabular-nums">
                        {formatIsoTimestamp(row.createdAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
