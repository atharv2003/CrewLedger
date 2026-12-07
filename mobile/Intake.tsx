import { useState } from 'react';
import { Image, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState } from 'expo-audio';
import { File } from 'expo-file-system';
import type { IntakeDraft } from '@crewledger/shared';
import { api, Button, color, localDate, s } from './lib.tsx';
import type { Draft } from './Log.tsx';

async function readBase64(uri: string) {
  if (Platform.OS !== 'web') return new File(uri).base64();
  const blob = await (await fetch(uri)).blob();
  return new Promise<string>((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]!);
    r.readAsDataURL(blob);
  });
}

/** Say it, snap it or type it: the server drafts a submission and the worker confirms it in the normal form. */
export function IntakeScreen({ onDraft }: { onDraft: (d: Draft) => void }) {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const rec = useAudioRecorderState(recorder);
  const [audio, setAudio] = useState<{ base64: string; mime: string }>();
  const [photo, setPhoto] = useState<string>();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const toggleRecording = async () => {
    setError(undefined);
    if (rec.isRecording) {
      await recorder.stop();
      const uri = recorder.uri;
      if (uri) setAudio({ base64: await readBase64(uri), mime: uri.endsWith('.webm') || Platform.OS === 'web' ? 'audio/webm' : 'audio/m4a' });
      return;
    }
    if (!(await requestRecordingPermissionsAsync()).granted) return setError('Microphone permission is off. Turn it on in Settings.');
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await recorder.prepareToRecordAsync();
    recorder.record();
  };

  const takePhoto = async () => {
    setError(undefined);
    if (Platform.OS !== 'web' && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return setError('Camera permission is off. Turn it on in Settings.');
    const r = await ImagePicker.launchCameraAsync({ base64: true, quality: 0.4, mediaTypes: ['images'] });
    if (!r.canceled && r.assets[0]?.base64) setPhoto(r.assets[0].base64);
  };

  const draft = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const d = await api<IntakeDraft>('/intake', {
        text: text || undefined, imageBase64: photo, audioBase64: audio?.base64, audioMime: audio?.mime, localDate: localDate(),
      });
      onDraft({ ...d, receiptBase64: d.kind === 'expense' ? photo : undefined });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const seconds = Math.floor((rec.durationMillis ?? 0) / 1000);
  return (
    <ScrollView contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
      <Text style={s.h1}>Quick entry</Text>
      <Text style={s.muted}>Say what you did, snap a receipt, or type it. We'll fill in the form and you check it before it's sent.</Text>

      <View style={s.card}>
        <Text style={s.h2}>Voice note</Text>
        <Text style={s.muted}>e.g. “7 to 3:30 at the duplex, 5 hours framing, 3 hours electrical, half hour lunch”</Text>
        <Button
          kind={rec.isRecording ? 'danger' : 'ghost'}
          title={rec.isRecording ? `Stop recording · 0:${String(seconds).padStart(2, '0')}` : audio ? 'Record again' : 'Record'}
          onPress={toggleRecording}
        />
        {audio && !rec.isRecording && <Text style={{ color: color.success, fontWeight: '600' }}>Voice note ready</Text>}
      </View>

      <View style={s.card}>
        <Text style={s.h2}>Photo</Text>
        <Text style={s.muted}>A receipt or a timesheet.</Text>
        <Button kind="ghost" title={photo ? 'Retake photo' : 'Take photo'} onPress={takePhoto} />
        {photo && <Image source={{ uri: `data:image/jpeg;base64,${photo}` }} style={{ width: 120, height: 160, borderRadius: 8 }} accessibilityLabel="Photo to read" />}
      </View>

      <View style={s.card}>
        <Text style={s.h2}>Or type it</Text>
        <TextInput style={[s.input, { minHeight: 90, paddingTop: 12, textAlignVertical: 'top' }]} value={text} onChangeText={setText} multiline placeholder="Bought rebar ties at Desert Lumber for the duplex, $84.37" placeholderTextColor={color.placeholder} accessibilityLabel="Describe your work" />
      </View>

      {error && <Text style={s.error} accessibilityRole="alert">{error}</Text>}
      <Button title={busy ? 'Reading…' : 'Fill in the form'} onPress={draft} disabled={busy || rec.isRecording || !(text.trim() || photo || audio)} />
    </ScrollView>
  );
}
