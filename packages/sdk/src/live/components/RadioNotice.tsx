import React, { useCallback } from 'react';
import * as ReactNative from 'react-native';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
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
  'agora.radio.licence': 'Licence: {licence}',
};

// `Linking` is read off the namespace at press time, not imported by name: a test that
// stands in for react-native with only the primitives it draws must not stop this
// module from loading.
/**
 * What a room says when it plays a radio station: whose broadcast it is, that it
 * is played from the station's own website (it is not made on Syra), and a link to
 * that site; and, for a station that broadcasts under a licence that asks to be
 * credited, the licence, linked to the page that states it.
 */
export function RadioNotice({ radio }: { radio: RoomRadio }) {
  const { useTheme, t } = useLiveConfig();
  const theme = useTheme();

  const tr = useCallback(
    (key: string): string => {
      const licence = radio.licence?.name ?? '';
      const text = t
        ? t(key, { station: radio.stationName, licence })
        : (RADIO_STRINGS[key] ?? key);
      return text.replace('{station}', radio.stationName).replace('{licence}', licence);
    },
    [t, radio.stationName, radio.licence?.name],
  );

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: `${theme.colors.card}80`, borderColor: theme.colors.border },
      ]}
    >
      <Text style={[styles.label, { color: theme.colors.text }]}>{tr('agora.radio.label')}</Text>
      <TouchableOpacity
        accessibilityRole="link"
        style={styles.action}
        onPress={() => void ReactNative.Linking.openURL(radio.officialSiteUrl)}
      >
        <Text style={[styles.link, { color: theme.colors.primary }]}>
          {tr('agora.radio.officialSite')}
        </Text>
      </TouchableOpacity>
      {radio.licence ? (
        <TouchableOpacity
          accessibilityRole="link"
          style={styles.action}
          onPress={() => void ReactNative.Linking.openURL(radio.licence?.url ?? '')}
        >
          <Text style={[styles.link, { color: theme.colors.primary }]}>
            {tr('agora.radio.licence')}
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginHorizontal: 16, marginTop: 12, padding: 12, borderRadius: 12, borderWidth: 1 },
  label: { fontSize: 14, lineHeight: 20 },
  action: { marginTop: 8, alignSelf: 'flex-start' },
  link: { fontSize: 13, fontWeight: '600' },
});
