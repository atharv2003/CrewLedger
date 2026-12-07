import { Platform, Pressable, StyleSheet, Text, type PressableProps } from 'react-native';
import * as SecureStore from 'expo-secure-store';

// On a phone, set EXPO_PUBLIC_API_URL to your computer's LAN address, e.g. http://192.168.1.20:4000
const BASE = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000';
const KEY = 'crewledger.token';

export const tokenStore = {
  get: () => (Platform.OS === 'web' ? Promise.resolve(localStorage.getItem(KEY)) : SecureStore.getItemAsync(KEY)),
  set: (t: string | null) =>
    Platform.OS === 'web'
      ? Promise.resolve(t ? localStorage.setItem(KEY, t) : localStorage.removeItem(KEY))
      : t ? SecureStore.setItemAsync(KEY, t) : SecureStore.deleteItemAsync(KEY),
};

let token: string | null = null;
let onSignedOut = () => {};
export const setSession = (t: string | null, signedOut?: () => void) => {
  token = t;
  if (signedOut) onSignedOut = signedOut;
};

export async function api<T>(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/api${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("Can't reach CrewLedger. Check your signal and try again; your entry is kept.");
  }
  if (res.status === 401 && token) onSignedOut();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export const localDate = (offsetDays = 0) => {
  const d = new Date(Date.now() + offsetDays * 864e5);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const newKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export const color = {
  primary: '#2563EB', primarySoft: '#EFF4FF', accent: '#C2410C', accentSoft: '#FFF4EC', bg: '#F8FAFC', fg: '#1E293B',
  card: '#FFFFFF', muted: '#E9EFF8', mutedFg: '#475569', border: '#E2E8F0', success: '#15803D', successSoft: '#ECFDF3',
  danger: '#DC2626', dangerSoft: '#FEF2F2', ai: '#7E22CE', aiSoft: '#F3E8FF', placeholder: '#94A3B8',
};

export function Button({ title, kind = 'primary', ...rest }: PressableProps & { title: string; kind?: 'primary' | 'ghost' | 'danger' }) {
  return (
    <Pressable
      accessibilityRole="button"
      {...rest}
      style={({ pressed }) => [s.btn, s[`btn_${kind}`], (pressed || rest.disabled) && { opacity: 0.6 }]}
    >
      <Text style={[s.btnText, kind !== 'primary' && { color: kind === 'danger' ? color.danger : color.fg }]}>{title}</Text>
    </Pressable>
  );
}

/** Tappable pill used for segmented choices and job / cost code pickers. */
export function Pill({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      hitSlop={4}
      style={[s.pill, selected && { backgroundColor: color.primary, borderColor: color.primary }]}
    >
      <Text style={[s.pillText, selected && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

const STATUS: Record<string, [string, string]> = {
  submitted: [color.accentSoft, color.accent], approved: [color.successSoft, color.success],
  paid: [color.successSoft, color.success], rejected: [color.dangerSoft, color.danger],
};
export const StatusChip = ({ status }: { status: string }) => (
  <Text style={[s.chip, { backgroundColor: STATUS[status]?.[0], color: STATUS[status]?.[1] }]}>{status === 'submitted' ? 'In review' : status[0]!.toUpperCase() + status.slice(1)}</Text>
);

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg },
  pad: { padding: 16, gap: 14, paddingBottom: 40 },
  h1: { fontSize: 24, fontWeight: '700', color: color.fg },
  h2: { fontSize: 16, fontWeight: '700', color: color.fg },
  label: { fontSize: 14, fontWeight: '600', color: color.fg, marginBottom: 6 },
  muted: { color: color.mutedFg, fontSize: 14 },
  card: { backgroundColor: color.card, borderRadius: 12, borderWidth: 1, borderColor: color.border, padding: 14, gap: 10 },
  input: { minHeight: 48, minWidth: 0, width: '100%', borderWidth: 1, borderColor: '#CBD5E1', borderRadius: 10, paddingHorizontal: 12, fontSize: 16, color: color.fg, backgroundColor: '#fff' },
  row: { flexDirection: 'row', gap: 10, alignItems: 'center' },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  btn: { minHeight: 50, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, borderWidth: 1, borderColor: 'transparent' },
  btn_primary: { backgroundColor: color.primary },
  btn_ghost: { backgroundColor: color.card, borderColor: color.border },
  btn_danger: { backgroundColor: color.card, borderColor: '#FECACA' },
  btnText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  pill: { minHeight: 44, paddingHorizontal: 14, borderRadius: 22, borderWidth: 1, borderColor: color.border, backgroundColor: color.card, justifyContent: 'center' },
  pillText: { fontSize: 15, fontWeight: '600', color: color.fg },
  chip: { fontSize: 12, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, overflow: 'hidden', alignSelf: 'flex-start' },
  error: { color: color.danger, backgroundColor: color.dangerSoft, padding: 12, borderRadius: 10, fontSize: 14 },
  ok: { color: color.success, backgroundColor: color.successSoft, padding: 12, borderRadius: 10, fontSize: 14, fontWeight: '600' },
});
