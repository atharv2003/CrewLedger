import { useRef, useState } from 'react';
import { Image, ScrollView, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { fmtHours, shiftMinutes, SubmissionInput, type IntakeDraft, type Job, type Kind } from '@crewledger/shared';
import { api, Button, color, localDate, newKey, Pill, s } from './lib.tsx';

export type Draft = IntakeDraft & { receiptBase64?: string };
type Split = { jobId: string | null; costCodeId: string | null; hours: string };

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** "730" → "07:30", "7" → "07:00", "15:3" stays as typed. */
const normalizeTime = (v: string) => {
  let d = v.replace(/\D/g, '');
  if (d.length <= 2 && d) return `${d.padStart(2, '0')}:00`;
  if (d.length === 3) d = `0${d}`;
  return d.length === 4 ? `${d.slice(0, 2)}:${d.slice(2)}` : v;
};

export function LogScreen({ jobs, draft, onDone }: { jobs: Job[]; draft?: Draft; onDone: () => void }) {
  const [kind, setKind] = useState<Kind>(draft?.kind ?? 'timecard');
  const [workDate, setWorkDate] = useState(draft?.workDate ?? localDate());
  const [start, setStart] = useState(draft?.start ?? '07:00');
  const [end, setEnd] = useState(draft?.end ?? '15:30');
  const [brk, setBrk] = useState(String(draft?.breakMinutes ?? 30));
  const [splits, setSplits] = useState<Split[]>(
    draft?.allocations.length
      ? draft.allocations.map((a) => ({ jobId: a.jobId, costCodeId: a.costCodeId, hours: String(+(a.minutes / 60).toFixed(2)) }))
      : [{ jobId: null, costCodeId: null, hours: '' }],
  );
  const [jobId, setJobId] = useState(draft?.expense?.jobId ?? draft?.jobId ?? null);
  const [costCodeId, setCostCodeId] = useState(draft?.expense?.costCodeId ?? null);
  const [amount, setAmount] = useState(draft?.expense ? (draft.expense.amountCents / 100).toFixed(2) : '');
  const [vendor, setVendor] = useState(draft?.expense?.vendor ?? '');
  const [note, setNote] = useState(draft?.note ?? '');
  const [receipt, setReceipt] = useState(draft?.receiptBase64);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const idempotencyKey = useRef(newKey()); // same key on every retry of this entry, so a flaky network can't double-submit

  const timesOk = HHMM.test(start) && HHMM.test(end);
  const total = timesOk ? shiftMinutes(start, end, Number(brk) || 0) : 0;
  const minutesOf = (sp: Split) => (splits.length === 1 ? total : Math.round(Number(sp.hours || 0) * 60));
  const assigned = splits.reduce((sum, sp) => sum + minutesOf(sp), 0);
  const setSplit = (i: number, patch: Partial<Split>) => setSplits(splits.map((sp, j) => (j === i ? { ...sp, ...patch } : sp)));

  const submit = async () => {
    setError(undefined);
    const source = draft ? 'ai' : 'manual';
    const body =
      kind === 'timecard'
        ? { kind, workDate, start, end, breakMinutes: Number(brk) || 0, note: note || undefined, source,
            allocations: splits.map((sp) => ({ jobId: sp.jobId, costCodeId: sp.costCodeId, minutes: minutesOf(sp) })) }
        : kind === 'expense'
          ? { kind, workDate, jobId, costCodeId, amountCents: Math.round(Number(amount) * 100), vendor, note: note || undefined, receiptBase64: receipt, source }
          : { kind, workDate, jobId, note, source };
    if (kind === 'timecard' && splits.some((sp) => !sp.jobId || !sp.costCodeId)) return setError('Pick a job and cost code for each part of the shift.');
    if (kind !== 'timecard' && !jobId) return setError('Pick a job.');
    if (kind === 'expense' && !costCodeId) return setError('Pick a cost code.');
    const check = SubmissionInput.safeParse(body);
    if (!check.success) return setError(check.error.issues[0]!.message);

    setBusy(true);
    try {
      await api('/submissions', body, { 'Idempotency-Key': idempotencyKey.current });
      idempotencyKey.current = newKey();
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pickReceipt = async (camera: boolean) => {
    if (camera && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return setError('Camera permission is off. Turn it on in Settings.');
    const opts = { base64: true, quality: 0.4, mediaTypes: ['images'] as ImagePicker.MediaType[] };
    const r = camera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
    if (!r.canceled && r.assets[0]?.base64) setReceipt(r.assets[0].base64);
  };

  return (
    <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
      {draft && (
        <View style={[s.card, { backgroundColor: color.aiSoft, borderColor: '#E9D5FF' }]}>
          <Text style={[s.h2, { color: color.ai }]}>AI draft · {Math.round(draft.confidence * 100)}% sure</Text>
          <Text style={s.muted}>Check every field, then submit. Nothing is sent until you do.</Text>
          {draft.transcript && <Text style={s.muted}>Heard: “{draft.transcript}”</Text>}
          {draft.warnings.map((w) => <Text key={w} style={{ color: color.accent, fontWeight: '600' }}>• {w}</Text>)}
        </View>
      )}

      <View style={s.wrap} accessibilityRole="radiogroup">
        <Pill label="Time" selected={kind === 'timecard'} onPress={() => setKind('timecard')} />
        <Pill label="Expense" selected={kind === 'expense'} onPress={() => setKind('expense')} />
        <Pill label="Job update" selected={kind === 'update'} onPress={() => setKind('update')} />
      </View>

      <View>
        <Text style={s.label}>Date</Text>
        <View style={s.row}>
          <TextInput style={[s.input, { flex: 1 }]} value={workDate} onChangeText={setWorkDate} placeholder="YYYY-MM-DD" placeholderTextColor={color.placeholder} accessibilityLabel="Work date" />
          <Pill label="Today" selected={workDate === localDate()} onPress={() => setWorkDate(localDate())} />
          <Pill label="Yesterday" selected={workDate === localDate(-1)} onPress={() => setWorkDate(localDate(-1))} />
        </View>
      </View>

      {kind === 'timecard' && (
        <>
          <View style={s.row}>
            <TimeField label="Start" value={start} onChange={setStart} />
            <TimeField label="End" value={end} onChange={setEnd} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={s.label}>Break (min)</Text>
              <TextInput style={s.input} value={brk} onChangeText={setBrk} keyboardType="number-pad" accessibilityLabel="Break minutes" />
            </View>
          </View>
          <Text style={s.muted}>
            {timesOk ? `Shift: ${fmtHours(total)} paid${end <= start ? ' · ends the next day' : ''}` : 'Enter times as HH:MM, 24-hour.'}
          </Text>

          {splits.map((sp, i) => (
            <View key={i} style={s.card}>
              <View style={[s.row, { justifyContent: 'space-between' }]}>
                <Text style={s.h2}>{splits.length > 1 ? `Part ${i + 1}` : 'Job'}</Text>
                {splits.length > 1 && <Text style={{ color: color.danger, fontWeight: '600', padding: 8 }} onPress={() => setSplits(splits.filter((_, j) => j !== i))} accessibilityRole="button">Remove</Text>}
              </View>
              <JobPicker jobs={jobs} jobId={sp.jobId} costCodeId={sp.costCodeId} onChange={(jobId, costCodeId) => setSplit(i, { jobId, costCodeId })} />
              {splits.length > 1 && (
                <View>
                  <Text style={s.label}>Hours on this</Text>
                  <TextInput style={s.input} value={sp.hours} onChangeText={(hours) => setSplit(i, { hours })} keyboardType="decimal-pad" placeholder="e.g. 4.5" placeholderTextColor={color.placeholder} accessibilityLabel={`Hours for part ${i + 1}`} />
                </View>
              )}
            </View>
          ))}
          {splits.length > 1 && (
            <Text style={{ color: assigned === total ? color.success : color.accent, fontWeight: '600' }}>
              {assigned === total ? 'Split matches the shift.' : `${fmtHours(Math.abs(total - assigned))} ${assigned < total ? 'left to assign' : 'over the shift'}`}
            </Text>
          )}
          <Button kind="ghost" title="+ Split across another job or task" onPress={() => setSplits([
            // going from one job to two: part 1 starts with the whole shift, then the worker moves hours over
            ...splits.map((sp) => (splits.length === 1 ? { ...sp, hours: String(+(total / 60).toFixed(2)) } : sp)),
            { jobId: null, costCodeId: null, hours: '' },
          ])} />
        </>
      )}

      {kind === 'expense' && (
        <>
          <View style={s.row}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={s.label}>Total ($)</Text>
              <TextInput style={s.input} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={color.placeholder} accessibilityLabel="Total in dollars" />
            </View>
            <View style={{ flex: 2, minWidth: 0 }}>
              <Text style={s.label}>Store or vendor</Text>
              <TextInput style={s.input} value={vendor} onChangeText={setVendor} accessibilityLabel="Vendor" />
            </View>
          </View>
          <View style={s.card}><JobPicker jobs={jobs} jobId={jobId} costCodeId={costCodeId} onChange={(j, c) => { setJobId(j); setCostCodeId(c); }} /></View>
          <View style={s.row}>
            <View style={{ flex: 1, minWidth: 0 }}><Button kind="ghost" title="Photo of receipt" onPress={() => pickReceipt(true)} /></View>
            <View style={{ flex: 1, minWidth: 0 }}><Button kind="ghost" title="From library" onPress={() => pickReceipt(false)} /></View>
          </View>
          {receipt && <Image source={{ uri: `data:image/jpeg;base64,${receipt}` }} style={{ width: 120, height: 160, borderRadius: 8 }} accessibilityLabel="Receipt photo" />}
        </>
      )}

      {kind === 'update' && (
        <View style={s.card}><JobPicker jobs={jobs} jobId={jobId} costCodeId={null} onChange={(j) => setJobId(j)} codes={false} /></View>
      )}

      <View>
        <Text style={s.label}>{kind === 'update' ? "What's happening on site" : 'Note (optional)'}</Text>
        <TextInput style={[s.input, { minHeight: 90, paddingTop: 12, textAlignVertical: 'top' }]} value={note} onChangeText={setNote} multiline accessibilityLabel="Note" />
      </View>

      {error && <Text style={s.error} accessibilityRole="alert">{error}</Text>}
      <Button title={busy ? 'Sending…' : 'Submit for approval'} onPress={submit} disabled={busy} />
    </ScrollView>
  );
}

function TimeField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text style={s.label}>{label}</Text>
      <TextInput
        style={[s.input, !HHMM.test(value) && { borderColor: color.accent }]}
        value={value}
        onChangeText={onChange}
        onBlur={() => onChange(normalizeTime(value))}
        keyboardType="numbers-and-punctuation"
        placeholder="07:00" placeholderTextColor={color.placeholder}
        maxLength={5}
        accessibilityLabel={`${label} time, 24 hour`}
      />
    </View>
  );
}

function JobPicker({ jobs, jobId, costCodeId, onChange, codes = true }: {
  jobs: Job[]; jobId: string | null; costCodeId: string | null; onChange: (jobId: string | null, costCodeId: string | null) => void; codes?: boolean;
}) {
  const job = jobs.find((j) => j._id === jobId);
  return (
    <View style={{ gap: 10 }}>
      <View style={s.wrap} accessibilityRole="radiogroup" accessibilityLabel="Job">
        {jobs.map((j) => <Pill key={j._id} label={j.code} selected={j._id === jobId} onPress={() => onChange(j._id, null)} />)}
      </View>
      {job && <Text style={s.muted}>{job.name} · {job.customerName}</Text>}
      {codes && job && (
        <>
          <Text style={s.label}>Cost code</Text>
          <View style={s.wrap} accessibilityRole="radiogroup" accessibilityLabel="Cost code">
            {job.costCodes.map((c) => <Pill key={c._id} label={`${c.code} ${c.name}`} selected={c._id === costCodeId} onPress={() => onChange(job._id, c._id)} />)}
          </View>
        </>
      )}
    </View>
  );
}
