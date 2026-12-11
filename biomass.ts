import type { AdminRegistration, TrackingStage } from '../types/biomass';

export const PIPELINE_STAGES: TrackingStage[] = [
  'Pending Verification',
  'Verified',
  'Scheduled for Milk-Run',
  'Collected',
  'At Biogas Plant',
  'Bio-Slurry Returned',
];

export const STAGE_DESCRIPTIONS: Record<TrackingStage, string> = {
  'Pending Verification':
    'Biomass intake logged and grouped in a catchment cluster. Share your SMS verification code with the hub admin.',
  Verified:
    'Unique Verification ID confirmed by the hub team. Ready for milk-run route scheduling.',
  'Scheduled for Milk-Run':
    'Assigned to an optimized GPS milk-run collection route for pickup.',
  Collected:
    'Biomass weighed and loaded onto the collection vehicle for plant transport.',
  'At Biogas Plant':
    'Undergoing anaerobic digestion to produce clean renewable bio-methane.',
  'Bio-Slurry Returned':
    'Nutrient-rich processed organic bio-slurry delivered back for your farm.',
};

export const UNIQUE_ID_REGEX = /^DCDB-[A-Z0-9]{6}$/;
export const E164_PHONE_REGEX = /^\+[1-9]\d{6,14}$/;
export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const COUNTRY_CODES = [
  { code: '+91', label: 'IN (+91)' },
  { code: '+1', label: 'US/CA (+1)' },
  { code: '+44', label: 'UK (+44)' },
  { code: '+971', label: 'UAE (+971)' },
  { code: '+61', label: 'AU (+61)' },
  { code: '+254', label: 'KE (+254)' },
  { code: '+55', label: 'BR (+55)' },
  { code: '+65', label: 'SG (+65)' },
];

export function formatE164Phone(countryCode: string, localNumber: string): string {
  const trimmed = localNumber.trim().replace(/[\s\-().]/g, '');
  if (!trimmed) return '';
  if (trimmed.startsWith('+')) {
    const digits = trimmed.slice(1).replace(/\D/g, '');
    return digits ? `+${digits}` : '';
  }
  if (trimmed.startsWith('00')) {
    const digits = trimmed.slice(2).replace(/\D/g, '');
    return digits ? `+${digits}` : '';
  }
  const digits = trimmed.replace(/\D/g, '').replace(/^0+/, '');
  if (!digits) return '';
  if (countryCode === '+91' && digits.length === 12 && digits.startsWith('91')) {
    return `+${digits}`;
  }
  const cleanCode = countryCode.startsWith('+') ? countryCode : `+${countryCode}`;
  return `${cleanCode}${digits}`;
}

export function formatIsoTimestamp(iso: string | null | undefined): string {
  if (!iso) return 'Just now';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Just now';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function exportSubmissionsCsv(rows: AdminRegistration[]): void {
  const escapeCsv = (val: string | number | boolean | null): string => {
    const str = String(val ?? '');
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const headers = [
    'Unique ID',
    'Full Name',
    'Email',
    'Phone',
    'Resource Type',
    'Estimated Kg',
    'Address',
    'Latitude',
    'Longitude',
    'Bio-Slurry Return',
    'Status',
    'Verified',
    'SMS Status',
    'Cluster',
    'Created At',
  ];

  const lines = [
    headers.map(escapeCsv).join(','),
    ...rows.map((r) =>
      [
        r.uniqueIdDisplay,
        r.fullName,
        r.email,
        r.phone,
        r.resourceType,
        r.estimatedKg,
        r.address,
        r.hasGps && r.latitude !== null ? r.latitude.toFixed(6) : '',
        r.hasGps && r.longitude !== null ? r.longitude.toFixed(6) : '',
        r.bioSlurryReturn ? 'Yes' : 'No',
        r.status,
        r.isVerified ? 'Verified' : 'Pending',
        r.smsStatus,
        r.clusterName,
        r.createdAt,
      ]
        .map(escapeCsv)
        .join(',')
    ),
  ];

  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `dcdb-submissions-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
