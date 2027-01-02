import React, { useCallback, useState } from 'react';
import * as ReactNative from 'react-native';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useLiveConfig } from '../context/LiveConfigContext';
import type { RoomRadio } from '../types';

/**
 * English source copy. Hosts with an i18n layer inject `t` (the Mention frontend
 * carries these keys in every locale); hosts without one fall back here.
 * `{station}` is the station's name.
 */
export const RADIO_STRINGS: Record<string, string> = {
  'agora.radio.label': 'Official broadcast from {station}, played from its website',
  'agora.radio.officialSite': 'Official site',
  'agora.radio.requestRemoval': 'Request removal',
  'agora.radio.removalPrompt': 'Why should this radio room be taken down?',
  'agora.radio.removalSend': 'Send',
  'agora.radio.removalCancel': 'Cancel',
  'agora.radio.removalSent': 'Thanks. We will review your request.',
  'agora.radio.removalFailed': "Couldn't send your request. Try again.",
};

/** The reason a removal request may carry; the backend refuses a longer one. */
export const RADIO_REMOVAL_REASON_MAX = 1000;

// `Linking` is read off the namespace at press time, not imported by name: a test that
// stands in for react-native with only the primitives it draws must not stop this
// module from loading.
/**
 * What a room says when it plays a radio station: who the broadcast is, that it
 * is played from the station's own website (not made on Syra), a link to that
 * site, and a way for anyone — the station included — to ask for the room to be
 * taken down ("Retirar"). The request goes to the admin queue; it never removes
 * the room by itself.
 */
export function RadioNotice({ radio }: { radio: RoomRadio }) {
  const { useTheme, roomsService, toast, t } = useLiveConfig();
  const theme = useTheme();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);

  const tr = useCallback(
    (key: string): string => {
      const text = t ? t(key, { station: radio.stationName }) : (RADIO_STRINGS[key] ?? key);
      return text.replace('{station}', radio.stationName);
    },
    [t, radio.stationName],
  );

  const send = async () => {
    const trimmed = reason.trim();
    if (!trimmed || sending) return;
    setSending(true);
    try {
      const sent = await roomsService.requestRadioRemoval(radio.id, trimmed);
      if (sent) {
        toast.success(tr('agora.radio.removalSent'));
        setAsking(false);
        setReason('');
      } else {
        toast.error(tr('agora.radio.removalFailed'));
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: `${theme.colors.card}80`, borderColor: theme.colors.border },
      ]}
    >
      <Text style={[styles.label, { color: theme.colors.text }]}>{tr('agora.radio.label')}</Text>
      <View style={styles.actions}>
        <TouchableOpacity
          accessibilityRole="link"
          onPress={() => void ReactNative.Linking.openURL(radio.officialSiteUrl)}
        >
          <Text style={[styles.link, { color: theme.colors.primary }]}>
            {tr('agora.radio.officialSite')}
          </Text>
        </TouchableOpacity>
        {!asking && (
          <TouchableOpacity accessibilityRole="button" onPress={() => setAsking(true)}>
            <Text style={[styles.link, { color: theme.colors.textSecondary }]}>
              {tr('agora.radio.requestRemoval')}
            </Text>
          </TouchableOpacity>
        )}
      </View>
      {asking && (
        <View style={styles.form}>
          <TextInput
            style={[
              styles.input,
              { backgroundColor: theme.colors.backgroundSecondary, color: theme.colors.text },
            ]}
            placeholder={tr('agora.radio.removalPrompt')}
            placeholderTextColor={theme.colors.textTertiary}
            value={reason}
            onChangeText={setReason}
            maxLength={RADIO_REMOVAL_REASON_MAX}
            multiline
          />
          <View style={styles.actions}>
            <TouchableOpacity
              accessibilityRole="button"
              disabled={!reason.trim() || sending}
              onPress={send}
            >
              <Text
                style={[
                  styles.link,
                  { color: theme.colors.primary, opacity: reason.trim() && !sending ? 1 : 0.5 },
                ]}
              >
                {tr('agora.radio.removalSend')}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity accessibilityRole="button" onPress={() => setAsking(false)}>
              <Text style={[styles.link, { color: theme.colors.textSecondary }]}>
                {tr('agora.radio.removalCancel')}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginHorizontal: 16, marginTop: 12, padding: 12, borderRadius: 12, borderWidth: 1 },
  label: { fontSize: 14, lineHeight: 20 },
  actions: { flexDirection: 'row', gap: 16, marginTop: 8 },
  link: { fontSize: 13, fontWeight: '600' },
  form: { marginTop: 4 },
  input: {
    minHeight: 64,
    borderRadius: 8,
    padding: 10,
    marginTop: 8,
    fontSize: 14,
    textAlignVertical: 'top',
  },
});
