import React, { useState, useEffect, forwardRef, useImperativeHandle } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ScrollView,
  FlatList,
  AccessibilityInfo,
} from 'react-native';
import MaterialCommunityIcons from '../icons/MaterialCommunityIcons';

import { useLiveConfig } from '../context/LiveConfigContext';
import { useLiveRoom } from '../context/LiveRoomContext';
import type { Room, House, RoomCategory } from '../types';
import { ROOM_CATEGORIES } from '../validation';
import { LIVE_COLOR, LIVE_TINT_COLOR } from '../colors';

/**
 * Failure copy the sheet shows INLINE. It used to go to the host `toast`, but
 * the sheet is usually presented in a native modal window, and a toast renders
 * in the main window underneath it: a failed create (a 401 from an expired
 * session, a network drop) looked like a button that did nothing.
 */
export const CREATE_ROOM_ERRORS = {
  createFailed:
    "Couldn't create the room. Check your connection and that you're signed in, then try again.",
  scheduleMissing: 'Enter a scheduled start time to schedule the room.',
} as const;

const TOPICS = [
  'Technology',
  'Music',
  'Sports',
  'Gaming',
  'News',
  'Politics',
  'Science',
  'Art',
  'Business',
  'Education',
  'Entertainment',
  'Health',
  'Culture',
  'Crypto',
  'AI',
] as const;

/**
 * English source copy for the category and language pickers. Hosts with an i18n
 * layer inject `t` (the Mention frontend carries these keys in every locale);
 * hosts without one fall back here.
 */
const PICKER_STRINGS: Record<string, string> = {
  'agora.category.label': 'Category',
  'agora.language.label': 'Language',
  'agora.language.hint': 'Left empty, the language and category come from your profile.',
  'agora.category.news': 'News',
  'agora.category.music': 'Music',
  'agora.category.talk': 'Talk',
  'agora.category.sports': 'Sports',
  'agora.category.culture': 'Culture',
  'agora.category.education': 'Education',
  'agora.category.technology': 'Technology',
  'agora.category.business': 'Business',
  'agora.category.entertainment': 'Entertainment',
  'agora.category.lifestyle': 'Lifestyle',
  'agora.category.other': 'Other',
};

/**
 * The languages a room can be tagged with, by their own name: a language is
 * recognised in its own words, whatever the app is shown in. The codes are
 * `rooms.language`'s primary subtags.
 */
const ROOM_LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Español' },
  { code: 'fr', name: 'Français' },
  { code: 'de', name: 'Deutsch' },
  { code: 'it', name: 'Italiano' },
  { code: 'pt', name: 'Português' },
  { code: 'ca', name: 'Català' },
  { code: 'ar', name: 'العربية' },
  { code: 'hi', name: 'हिन्दी' },
  { code: 'bn', name: 'বাংলা' },
  { code: 'id', name: 'Bahasa Indonesia' },
  { code: 'ja', name: '日本語' },
  { code: 'zh', name: '中文' },
  { code: 'ru', name: 'Русский' },
  { code: 'tr', name: 'Türkçe' },
] as const;

const ROOM_TYPES = [
  {
    value: 'talk' as const,
    label: 'Talk',
    icon: 'microphone' as const,
    description: 'Open conversation',
  },
  {
    value: 'stage' as const,
    label: 'Stage',
    icon: 'account-voice' as const,
    description: 'Panel discussion',
  },
  {
    value: 'broadcast' as const,
    label: 'Broadcast',
    icon: 'broadcast' as const,
    description: 'One-to-many stream',
  },
] as const;

/**
 * The accessibility props of one option in an exclusive choice — the room type,
 * the house, the topic, who may speak. Each of those is a group of which one
 * option is chosen, drawn as tinted cards and chips, and the tint was all that
 * said which one: a screen reader met a row of unnamed focusable boxes with no
 * role and no selected state (OxyHQ/Mention#1124). A radio in a radiogroup is
 * what these are, and it announces the choice and whether it is the one made.
 */
function choiceProps(label: string, selected: boolean) {
  return {
    accessibilityRole: 'radio' as const,
    accessibilityState: { checked: selected },
    accessibilityLabel: label,
  };
}

export interface CreateRoomSheetRef {
  handleCreateAndStart: () => void;
  handleSchedule: () => void;
  handleCreateForEmbed: () => void;
}

export interface CreateRoomFormState {
  isValid: boolean;
  loading: boolean;
  hasScheduledStart: boolean;
}

interface CreateRoomSheetProps {
  onClose: () => void;
  onRoomCreated?: (room: Room) => void;
  mode?: 'standalone' | 'embed';
  ScrollViewComponent?: React.ComponentType<{ children: React.ReactNode }>;
  hideFooter?: boolean;
  onFormStateChange?: (state: CreateRoomFormState) => void;
  houses?: House[];
}

export const CreateRoomSheet = forwardRef<CreateRoomSheetRef, CreateRoomSheetProps>(
  (
    {
      onClose,
      onRoomCreated,
      mode = 'standalone',
      ScrollViewComponent,
      hideFooter = false,
      onFormStateChange,
      houses,
    },
    ref,
  ) => {
    const Scroll = ScrollViewComponent || ScrollView;
    const { useTheme, roomsService, toast, t } = useLiveConfig();
    const theme = useTheme();
    const { joinLiveRoom } = useLiveRoom();
    const tr = (key: string): string => (t ? t(key) : (PICKER_STRINGS[key] ?? key));
    const [category, setCategory] = useState<RoomCategory | null>(null);
    const [language, setLanguage] = useState<string | null>(null);
    const [title, setTitle] = useState('');
    const [description, setDescription] = useState('');
    const [topic, setTopic] = useState('');
    const [scheduledStart, setScheduledStart] = useState('');
    const [speakerPermission, setSpeakerPermission] = useState<
      'everyone' | 'followers' | 'invited'
    >('invited');
    const [roomType, setRoomType] = useState<'talk' | 'stage' | 'broadcast'>('talk');
    const [selectedHouse, setSelectedHouse] = useState<House | null>(null);
    const [recordingEnabled, setRecordingEnabled] = useState(true);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const isValid = title.trim().length > 0;
    const isBroadcast = roomType === 'broadcast';

    useEffect(() => {
      onFormStateChange?.({ isValid, loading, hasScheduledStart: !!scheduledStart.trim() });
    }, [isValid, loading, scheduledStart, onFormStateChange]);

    const buildCreatePayload = () => ({
      title: title.trim(),
      description: description.trim() || undefined,
      topic: topic.trim() || undefined,
      // Left unpicked, the backend takes both from the host's profile.
      category: category ?? undefined,
      language: language ?? undefined,
      speakerPermission: isBroadcast ? ('invited' as const) : speakerPermission,
      type: roomType,
      ownerType: selectedHouse ? ('house' as const) : ('profile' as const),
      houseId: selectedHouse?.id,
      recordingEnabled,
    });

    // Keep the sheet open and say what went wrong where the user is looking, so
    // they can fix it and retry. Screen readers get it announced too.
    const showError = (message: string) => {
      setError(message);
      AccessibilityInfo.announceForAccessibility?.(message);
    };

    const handleCreateAndStart = async () => {
      if (!isValid || loading) return;

      setError(null);
      setLoading(true);
      try {
        const room = await roomsService.createRoom(buildCreatePayload());

        if (room) {
          const started = await roomsService.startRoom(room.id);
          onClose();
          if (started) {
            joinLiveRoom(room.id);
          } else {
            toast.error('Room created but failed to start');
          }
          onRoomCreated?.(room);
        } else {
          showError(CREATE_ROOM_ERRORS.createFailed);
        }
      } catch (err) {
        console.error('Error creating room:', err);
        showError(CREATE_ROOM_ERRORS.createFailed);
      } finally {
        setLoading(false);
      }
    };

    const handleSchedule = async () => {
      if (!isValid || loading) return;

      if (!scheduledStart.trim()) {
        showError(CREATE_ROOM_ERRORS.scheduleMissing);
        return;
      }

      setError(null);
      setLoading(true);
      try {
        const room = await roomsService.createRoom({
          ...buildCreatePayload(),
          scheduledStart: scheduledStart.trim(),
        });

        if (room) {
          onClose();
          onRoomCreated?.(room);
        } else {
          showError(CREATE_ROOM_ERRORS.createFailed);
        }
      } catch (err) {
        console.error('Error creating room:', err);
        showError(CREATE_ROOM_ERRORS.createFailed);
      } finally {
        setLoading(false);
      }
    };

    const handleCreateForEmbed = async () => {
      if (!isValid || loading) return;

      setError(null);
      setLoading(true);
      try {
        const room = await roomsService.createRoom(buildCreatePayload());

        if (room) {
          onClose();
          onRoomCreated?.(room);
        } else {
          showError(CREATE_ROOM_ERRORS.createFailed);
        }
      } catch (err) {
        console.error('Error creating room:', err);
        showError(CREATE_ROOM_ERRORS.createFailed);
      } finally {
        setLoading(false);
      }
    };

    useImperativeHandle(
      ref,
      () => ({
        handleCreateAndStart,
        handleSchedule,
        handleCreateForEmbed,
      }),
      [handleCreateAndStart, handleSchedule, handleCreateForEmbed],
    );

    const renderFooterContent = () => {
      if (hideFooter) return null;
      return (
        <View
          style={[
            styles.footer,
            { borderTopColor: theme.colors.border, backgroundColor: theme.colors.background },
          ]}
        >
          {mode === 'standalone' ? (
            <>
              <TouchableOpacity
                style={[
                  styles.primaryButton,
                  {
                    backgroundColor: isValid
                      ? theme.colors.primary
                      : theme.colors.backgroundSecondary,
                    opacity: loading ? 0.6 : 1,
                  },
                ]}
                onPress={handleCreateAndStart}
                disabled={!isValid || loading}
              >
                <MaterialCommunityIcons
                  name="play"
                  size={20}
                  color={isValid ? theme.colors.card : theme.colors.textSecondary}
                />
                <Text
                  style={[
                    styles.primaryButtonText,
                    { color: isValid ? theme.colors.card : theme.colors.textSecondary },
                  ]}
                >
                  {loading ? 'Creating...' : 'Start Now'}
                </Text>
              </TouchableOpacity>

              {scheduledStart.trim() && (
                <TouchableOpacity
                  style={[
                    styles.secondaryButton,
                    {
                      backgroundColor: theme.colors.backgroundSecondary,
                      borderColor: theme.colors.border,
                      opacity: loading ? 0.6 : 1,
                    },
                  ]}
                  onPress={handleSchedule}
                  disabled={!isValid || loading}
                >
                  <MaterialCommunityIcons name="calendar" size={20} color={theme.colors.text} />
                  <Text style={[styles.secondaryButtonText, { color: theme.colors.text }]}>
                    Schedule Room
                  </Text>
                </TouchableOpacity>
              )}
            </>
          ) : (
            <TouchableOpacity
              style={[
                styles.primaryButton,
                {
                  backgroundColor: isValid
                    ? theme.colors.primary
                    : theme.colors.backgroundSecondary,
                  opacity: loading ? 0.6 : 1,
                },
              ]}
              onPress={handleCreateForEmbed}
              disabled={!isValid || loading}
            >
              <MaterialCommunityIcons
                name="radio"
                size={20}
                color={isValid ? theme.colors.card : theme.colors.textSecondary}
              />
              <Text
                style={[
                  styles.primaryButtonText,
                  { color: isValid ? theme.colors.card : theme.colors.textSecondary },
                ]}
              >
                {loading ? 'Creating...' : 'Create Room'}
              </Text>
            </TouchableOpacity>
          )}
        </View>
      );
    };

    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
          <TouchableOpacity
            onPress={onClose}
            style={styles.headerCloseBtn}
            accessibilityRole="button"
            accessibilityLabel="Close"
          >
            <MaterialCommunityIcons name="close" size={20} color={theme.colors.text} />
          </TouchableOpacity>
          <Text style={[styles.headerTitle, { color: theme.colors.text }]}>Create Room</Text>
          <View style={{ width: 28 }} />
        </View>

        {error && (
          <View
            testID="create-room-error"
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
            style={[
              styles.errorBanner,
              { backgroundColor: LIVE_TINT_COLOR, borderColor: LIVE_COLOR },
            ]}
          >
            <MaterialCommunityIcons name="alert-circle-outline" size={18} color={LIVE_COLOR} />
            <Text style={[styles.errorText, { color: theme.colors.text }]}>{error}</Text>
          </View>
        )}

        <Scroll
          style={{ flex: 1 }}
          contentContainerStyle={[styles.scrollContent, hideFooter && { paddingBottom: 72 }]}
          keyboardShouldPersistTaps="handled"
        >
          {/* Room Type Selector */}
          <View style={[styles.inputSection, styles.sectionPadded]}>
            <Text style={[styles.label, { color: theme.colors.text }]}>Room Type</Text>
            <View
              style={styles.typeSelector}
              accessibilityRole="radiogroup"
              accessibilityLabel="Room type"
            >
              {ROOM_TYPES.map((rt) => {
                const selected = roomType === rt.value;
                return (
                  <TouchableOpacity
                    key={rt.value}
                    style={[
                      styles.typeCard,
                      {
                        backgroundColor: selected
                          ? theme.colors.primary
                          : theme.colors.backgroundSecondary,
                        borderColor: selected ? theme.colors.primary : theme.colors.border,
                      },
                    ]}
                    onPress={() => setRoomType(rt.value)}
                    {...choiceProps(`${rt.label}. ${rt.description}`, selected)}
                    testID={`create-room-type-${rt.value}`}
                  >
                    <MaterialCommunityIcons
                      name={rt.icon}
                      size={22}
                      color={selected ? '#FFFFFF' : theme.colors.textSecondary}
                    />
                    <Text
                      style={[
                        styles.typeCardLabel,
                        { color: selected ? '#FFFFFF' : theme.colors.text },
                      ]}
                    >
                      {rt.label}
                    </Text>
                    <Text
                      style={[
                        styles.typeCardDesc,
                        { color: selected ? 'rgba(255,255,255,0.8)' : theme.colors.textSecondary },
                      ]}
                    >
                      {rt.description}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* House Picker */}
          {houses && houses.length > 0 && (
            <View style={styles.inputSection}>
              <Text style={[styles.label, styles.sectionPadded, { color: theme.colors.text }]}>
                Create for
              </Text>
              <FlatList
                accessibilityRole="radiogroup"
                accessibilityLabel="Create for"
                horizontal
                showsHorizontalScrollIndicator={false}
                data={[null, ...houses]}
                keyExtractor={(item) => item?.id ?? 'personal'}
                contentContainerStyle={styles.chipList}
                renderItem={({ item }) => {
                  const selected = item === null ? !selectedHouse : selectedHouse?.id === item.id;
                  return (
                    <TouchableOpacity
                      style={[
                        styles.chip,
                        {
                          backgroundColor: selected
                            ? theme.colors.primary
                            : theme.colors.backgroundSecondary,
                        },
                      ]}
                      onPress={() => setSelectedHouse(item)}
                      {...choiceProps(item ? item.name : 'Personal', selected)}
                    >
                      {item && (
                        <MaterialCommunityIcons
                          name="home-group"
                          size={14}
                          color={selected ? '#FFFFFF' : theme.colors.textSecondary}
                          style={{ marginRight: 4 }}
                        />
                      )}
                      <Text
                        style={[
                          styles.chipText,
                          { color: selected ? '#FFFFFF' : theme.colors.text },
                        ]}
                      >
                        {item ? item.name : 'Personal'}
                      </Text>
                    </TouchableOpacity>
                  );
                }}
              />
            </View>
          )}

          <View style={[styles.inputSection, styles.sectionPadded]}>
            <Text style={[styles.label, { color: theme.colors.text }]}>Title *</Text>
            <TextInput
              style={[
                styles.input,
                { backgroundColor: theme.colors.backgroundSecondary, color: theme.colors.text },
              ]}
              placeholder="What's your room about?"
              placeholderTextColor={theme.colors.textTertiary}
              value={title}
              onChangeText={setTitle}
              maxLength={100}
            />
            <Text style={[styles.charCount, { color: theme.colors.textTertiary }]}>
              {title.length}/100
            </Text>
          </View>

          <View style={styles.inputSection}>
            <Text style={[styles.label, styles.sectionPadded, { color: theme.colors.text }]}>
              Topic
            </Text>
            <FlatList
              accessibilityRole="radiogroup"
              accessibilityLabel="Topic"
              horizontal
              showsHorizontalScrollIndicator={false}
              data={TOPICS}
              keyExtractor={(item) => item}
              contentContainerStyle={styles.chipList}
              renderItem={({ item }) => {
                const selected = topic === item;
                return (
                  <TouchableOpacity
                    style={[
                      styles.chip,
                      {
                        backgroundColor: selected
                          ? theme.colors.primary
                          : theme.colors.backgroundSecondary,
                      },
                    ]}
                    onPress={() => setTopic(selected ? '' : item)}
                    {...choiceProps(item, selected)}
                  >
                    <Text
                      style={[styles.chipText, { color: selected ? '#FFFFFF' : theme.colors.text }]}
                    >
                      {item}
                    </Text>
                  </TouchableOpacity>
                );
              }}
            />
          </View>

          <View style={styles.inputSection}>
            <Text style={[styles.label, styles.sectionPadded, { color: theme.colors.text }]}>
              {tr('agora.category.label')}
            </Text>
            <FlatList
              accessibilityRole="radiogroup"
              accessibilityLabel={tr('agora.category.label')}
              horizontal
              showsHorizontalScrollIndicator={false}
              data={ROOM_CATEGORIES}
              keyExtractor={(item) => item}
              contentContainerStyle={styles.chipList}
              renderItem={({ item }) => {
                const selected = category === item;
                const label = tr(`agora.category.${item}`);
                return (
                  <TouchableOpacity
                    style={[
                      styles.chip,
                      {
                        backgroundColor: selected
                          ? theme.colors.primary
                          : theme.colors.backgroundSecondary,
                      },
                    ]}
                    onPress={() => setCategory(selected ? null : item)}
                    testID={`create-room-category-${item}`}
                    {...choiceProps(label, selected)}
                  >
                    <Text
                      style={[styles.chipText, { color: selected ? '#FFFFFF' : theme.colors.text }]}
                    >
                      {label}
                    </Text>
                  </TouchableOpacity>
                );
              }}
            />
          </View>

          <View style={styles.inputSection}>
            <Text style={[styles.label, styles.sectionPadded, { color: theme.colors.text }]}>
              {tr('agora.language.label')}
            </Text>
            <FlatList
              accessibilityRole="radiogroup"
              accessibilityLabel={tr('agora.language.label')}
              horizontal
              showsHorizontalScrollIndicator={false}
              data={ROOM_LANGUAGES}
              keyExtractor={(item) => item.code}
              contentContainerStyle={styles.chipList}
              renderItem={({ item }) => {
                const selected = language === item.code;
                return (
                  <TouchableOpacity
                    style={[
                      styles.chip,
                      {
                        backgroundColor: selected
                          ? theme.colors.primary
                          : theme.colors.backgroundSecondary,
                      },
                    ]}
                    onPress={() => setLanguage(selected ? null : item.code)}
                    testID={`create-room-language-${item.code}`}
                    {...choiceProps(item.name, selected)}
                  >
                    <Text
                      style={[styles.chipText, { color: selected ? '#FFFFFF' : theme.colors.text }]}
                    >
                      {item.name}
                    </Text>
                  </TouchableOpacity>
                );
              }}
            />
            <Text
              style={[styles.charCount, styles.sectionPadded, { color: theme.colors.textTertiary }]}
            >
              {tr('agora.language.hint')}
            </Text>
          </View>

          <View style={[styles.inputSection, styles.sectionPadded]}>
            <Text style={[styles.label, { color: theme.colors.text }]}>Description</Text>
            <TextInput
              style={[
                styles.textArea,
                { backgroundColor: theme.colors.backgroundSecondary, color: theme.colors.text },
              ]}
              placeholder="Tell people what to expect..."
              placeholderTextColor={theme.colors.textTertiary}
              value={description}
              onChangeText={setDescription}
              multiline
              numberOfLines={3}
              maxLength={500}
            />
          </View>

          {/* Hide speaker permission for broadcast (backend forces invited) */}
          {!isBroadcast && (
            <View style={[styles.inputSection, styles.sectionPadded]}>
              <Text style={[styles.label, { color: theme.colors.text }]}>Who can speak?</Text>
              <View
                style={styles.radioGroup}
                accessibilityRole="radiogroup"
                accessibilityLabel="Who can speak?"
              >
                {[
                  { value: 'everyone' as const, label: 'Everyone', icon: 'earth' as const },
                  {
                    value: 'followers' as const,
                    label: 'People you follow',
                    icon: 'account-group' as const,
                  },
                  {
                    value: 'invited' as const,
                    label: 'Only invited speakers',
                    icon: 'account-plus' as const,
                  },
                ].map((option, index, arr) => {
                  const selected = speakerPermission === option.value;
                  const isFirst = index === 0;
                  const isLast = index === arr.length - 1;
                  return (
                    <TouchableOpacity
                      key={option.value}
                      style={[
                        styles.radioRow,
                        {
                          backgroundColor: theme.colors.backgroundSecondary,
                          borderTopLeftRadius: isFirst ? 12 : 0,
                          borderTopRightRadius: isFirst ? 12 : 0,
                          borderBottomLeftRadius: isLast ? 12 : 0,
                          borderBottomRightRadius: isLast ? 12 : 0,
                        },
                      ]}
                      onPress={() => setSpeakerPermission(option.value)}
                      {...choiceProps(option.label, selected)}
                    >
                      <MaterialCommunityIcons
                        name={option.icon}
                        size={18}
                        color={selected ? theme.colors.primary : theme.colors.textSecondary}
                      />
                      <Text
                        style={[
                          styles.radioLabel,
                          { color: selected ? theme.colors.primary : theme.colors.text },
                        ]}
                      >
                        {option.label}
                      </Text>
                      <View
                        style={[
                          styles.radioCircle,
                          {
                            borderColor: selected ? theme.colors.primary : theme.colors.border,
                            backgroundColor: selected ? theme.colors.primary : 'transparent',
                          },
                        ]}
                      >
                        {selected && (
                          <MaterialCommunityIcons name="check" size={12} color="#FFFFFF" />
                        )}
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}

          {mode === 'standalone' && (
            <View style={[styles.inputSection, styles.sectionPadded]}>
              <Text style={[styles.label, { color: theme.colors.text }]}>Schedule (Optional)</Text>
              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: theme.colors.backgroundSecondary, color: theme.colors.text },
                ]}
                placeholder="e.g., 2024-03-20 14:00"
                placeholderTextColor={theme.colors.textTertiary}
                value={scheduledStart}
                onChangeText={setScheduledStart}
              />
            </View>
          )}

          <View style={[styles.inputSection, styles.sectionPadded]}>
            <TouchableOpacity
              style={[styles.toggleRow, { backgroundColor: theme.colors.backgroundSecondary }]}
              onPress={() => setRecordingEnabled(!recordingEnabled)}
            >
              <MaterialCommunityIcons
                name={recordingEnabled ? 'record-circle' : 'record-circle-outline'}
                size={20}
                color={recordingEnabled ? '#FF0000' : theme.colors.textSecondary}
              />
              <View style={{ flex: 1 }}>
                <Text style={[styles.toggleLabel, { color: theme.colors.text }]}>Auto-record</Text>
                <Text style={{ fontSize: 11, color: theme.colors.textSecondary }}>
                  Record audio when room goes live (max 1h, expires in 6 months)
                </Text>
              </View>
              <View
                style={[
                  styles.toggleIndicator,
                  {
                    backgroundColor: recordingEnabled ? theme.colors.primary : theme.colors.border,
                  },
                ]}
              >
                <View
                  style={[
                    styles.toggleDot,
                    recordingEnabled && { transform: [{ translateX: 14 }] },
                  ]}
                />
              </View>
            </TouchableOpacity>
          </View>
        </Scroll>

        {renderFooterContent()}
      </View>
    );
  },
);

CreateRoomSheet.displayName = 'CreateRoomSheet';

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: 0.5,
  },
  headerCloseBtn: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { fontSize: 16, fontWeight: '600' },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  errorText: { flex: 1, fontSize: 13, lineHeight: 18 },
  scrollContent: { paddingVertical: 16, paddingBottom: 12 },
  sectionPadded: { paddingHorizontal: 16 },
  inputSection: { marginBottom: 16 },
  label: { fontSize: 13, fontWeight: '600', marginBottom: 6 },
  input: {
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
  },
  textArea: {
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
    minHeight: 72,
    textAlignVertical: 'top',
  },
  charCount: { fontSize: 11, marginTop: 4 },
  typeSelector: {
    flexDirection: 'row',
    gap: 10,
  },
  typeCard: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 8,
    borderRadius: 12,
    borderWidth: 1,
    gap: 4,
  },
  typeCardLabel: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 2,
  },
  typeCardDesc: {
    fontSize: 10,
    textAlign: 'center',
  },
  chipList: { gap: 8, paddingHorizontal: 16 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
  },
  chipText: { fontSize: 13, fontWeight: '500' },
  radioGroup: {
    gap: 3,
  },
  radioRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  radioLabel: { fontSize: 14, flex: 1 },
  radioCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footer: {
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 14,
    borderTopWidth: 0.5,
  },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: 22,
    gap: 6,
  },
  primaryButtonText: { fontSize: 15, fontWeight: '600' },
  secondaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: 22,
    borderWidth: 1,
    gap: 6,
  },
  secondaryButtonText: { fontSize: 15, fontWeight: '600' },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
  },
  toggleLabel: { fontSize: 14, fontWeight: '500' },
  toggleIndicator: {
    width: 36,
    height: 22,
    borderRadius: 11,
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  toggleDot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#FFFFFF',
  },
});

export default CreateRoomSheet;
