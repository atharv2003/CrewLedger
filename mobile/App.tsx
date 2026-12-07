import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, Pressable, RefreshControl, Text, TextInput, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { Ionicons } from '@expo/vector-icons';
import { fmtHours, fmtMoney, type Job, type Submission, type User } from '@crewledger/shared';
import { api, Button, color, s, setSession, StatusChip, tokenStore } from './lib.tsx';
import { LogScreen, type Draft } from './Log.tsx';
import { IntakeScreen } from './Intake.tsx';

type Tab = 'log' | 'intake' | 'history';

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <SafeAreaView style={s.screen} edges={['top', 'bottom']}>
        <Root />
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

function Root() {
  const [token, setToken] = useState<string | null | undefined>(undefined); // undefined = still reading storage
  const signOut = useCallback(() => { tokenStore.set(null); setSession(null); setToken(null); }, []);
  useEffect(() => { tokenStore.get().then((t) => { setSession(t, signOut); setToken(t); }); }, [signOut]);

  if (token === undefined) return <ActivityIndicator style={{ flex: 1 }} color={color.primary} />;
  if (!token) return <Login onIn={(t) => { tokenStore.set(t); setSession(t, signOut); setToken(t); }} />;
  return <Home onSignOut={signOut} />;
}

function Home({ onSignOut }: { onSignOut: () => void }) {
  const [me, setMe] = useState<User>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [tab, setTab] = useState<Tab>('log');
  const [draft, setDraft] = useState<Draft>();
  const [formKey, setFormKey] = useState(0); // bump to reset the form
  const [flash, setFlash] = useState<string>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    Promise.all([api<{ user: User }>('/me'), api<Job[]>('/jobs')])
      .then(([m, j]) => { setMe(m.user); setJobs(j.filter((x) => x.status === 'active')); })
      .catch((e: Error) => setError(e.message));
  }, []);

  const go = (t: Tab) => { setFlash(undefined); setTab(t); };

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[s.row, { paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderColor: color.border, backgroundColor: color.card }]}>
        <View style={{ width: 32, height: 32, borderRadius: 8, backgroundColor: color.primary, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="construct" size={18} color="#fff" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={s.h2}>CrewLedger</Text>
          <Text style={[s.muted, { fontSize: 13 }]}>{me ? `${me.name} · ${fmtMoney(me.hourlyRateCents)}/h` : ' '}</Text>
        </View>
        <Pressable onPress={onSignOut} accessibilityRole="button" accessibilityLabel="Sign out" hitSlop={10} style={{ padding: 8 }}>
          <Ionicons name="log-out-outline" size={24} color={color.mutedFg} />
        </Pressable>
      </View>

      {error && <Text style={[s.error, { margin: 16 }]}>{error}</Text>}
      {flash && <Text style={[s.ok, { marginHorizontal: 16, marginTop: 12 }]} accessibilityLiveRegion="polite">{flash}</Text>}

      <View style={{ flex: 1 }}>
        {tab === 'log' && (
          <LogScreen
            key={formKey}
            jobs={jobs}
            draft={draft}
            onDone={() => { setDraft(undefined); setFormKey((k) => k + 1); setTab('history'); setFlash('Sent for approval.'); }}
          />
        )}
        {tab === 'intake' && <IntakeScreen onDraft={(d) => { setDraft(d); setFormKey((k) => k + 1); go('log'); }} />}
        {tab === 'history' && <History jobs={jobs} />}
      </View>

      <View style={{ flexDirection: 'row', borderTopWidth: 1, borderColor: color.border, backgroundColor: color.card }} accessibilityRole="tablist">
        <TabButton icon="time-outline" label="Log" active={tab === 'log'} onPress={() => go('log')} />
        <TabButton icon="sparkles-outline" label="Quick entry" active={tab === 'intake'} onPress={() => go('intake')} />
        <TabButton icon="list-outline" label="My entries" active={tab === 'history'} onPress={() => go('history')} />
      </View>
    </KeyboardAvoidingView>
  );
}

function TabButton({ icon, label, active, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; active: boolean; onPress: () => void }) {
  const tint = active ? color.primary : color.mutedFg;
  return (
    <Pressable onPress={onPress} accessibilityRole="tab" accessibilityState={{ selected: active }} style={{ flex: 1, alignItems: 'center', paddingVertical: 8, minHeight: 56 }}>
      <Ionicons name={icon} size={24} color={tint} />
      <Text style={{ fontSize: 12, fontWeight: '600', color: tint }}>{label}</Text>
    </Pressable>
  );
}

function History({ jobs }: { jobs: Job[] }) {
  const [items, setItems] = useState<Submission[]>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const load = useCallback(() => {
    setLoading(true);
    api<Submission[]>('/submissions?limit=100').then(setItems, (e: Error) => setError(e.message)).finally(() => setLoading(false));
  }, []);
  useEffect(load, [load]);
  const code = (id: string) => jobs.find((j) => j._id === id)?.code ?? 'Job';

  return (
    <FlatList
      data={items ?? []}
      keyExtractor={(x) => x._id}
      contentContainerStyle={s.pad}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}
      ListHeaderComponent={error ? <Text style={s.error}>{error}</Text> : undefined}
      ListEmptyComponent={items ? <Text style={s.muted}>Nothing yet. Your entries show up here with their approval status.</Text> : undefined}
      renderItem={({ item: x }) => {
        const cost = x.lines.reduce((a, l) => a + l.costCents, 0);
        const minutes = x.lines.reduce((a, l) => a + (l.minutes ?? 0), 0);
        return (
          <View style={s.card}>
            <View style={[s.row, { justifyContent: 'space-between' }]}>
              <Text style={s.h2}>{x.kind === 'timecard' ? fmtHours(minutes) : x.kind === 'expense' ? fmtMoney(cost) : 'Update'}</Text>
              <StatusChip status={x.status} />
            </View>
            <Text style={s.muted}>
              {x.workDate} · {[...new Set(x.lines.map((l) => code(l.jobId)))].join(', ')}
              {x.kind === 'timecard' && ` · ${x.start}–${x.end} · ${fmtMoney(cost)}`}
              {x.kind === 'expense' && ` · ${x.vendor}`}
            </Text>
            {x.kind === 'update' && <Text>{x.note}</Text>}
            {x.rejectReason && <Text style={{ color: color.danger }}>Rejected: {x.rejectReason}</Text>}
          </View>
        );
      }}
    />
  );
}

function Login({ onIn }: { onIn: (token: string) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      onIn((await api<{ token: string }>('/auth/login', { email, password })).token);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <KeyboardAvoidingView style={{ flex: 1, justifyContent: 'center' }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[s.pad, { maxWidth: 440, width: '100%', alignSelf: 'center' }]}>
        <View style={{ width: 48, height: 48, borderRadius: 12, backgroundColor: color.primary, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="construct" size={26} color="#fff" />
        </View>
        <Text style={s.h1}>Sign in to CrewLedger</Text>
        <Text style={s.muted}>Log your hours, expenses and job updates. Your office sets up your account.</Text>
        <View>
          <Text style={s.label}>Email</Text>
          <TextInput style={s.input} value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="emailAddress" accessibilityLabel="Email" />
        </View>
        <View>
          <Text style={s.label}>Password</Text>
          <TextInput style={s.input} value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" textContentType="password" onSubmitEditing={submit} accessibilityLabel="Password" />
        </View>
        {error && <Text style={s.error} accessibilityRole="alert">{error}</Text>}
        <Button title={busy ? 'Signing in…' : 'Sign in'} onPress={submit} disabled={busy || !email || !password} />
      </View>
    </KeyboardAvoidingView>
  );
}
