// Types
export type {
  Room,
  RoomParticipant,
  Recording,
  House,
  HouseMember,
  Series,
  SeriesEpisode,
  Recurrence,
  RoomTemplate,
  RoomAttachment,
  RoomAttachmentData,
  RoomCategory,
  RoomRadio,
  ParticipantsUpdateData,
  MuteUpdateData,
  SpeakerRequestData,
  RecordingStateData,
  StreamInfo,
  UserEntity,
  LiveTheme,
  HttpRequestConfig,
  HttpClient,
  FileDownloadService,
} from './types';

// Colors — the live-rooms brand palette (live-indicator red, room-type accents).
// Everything else themes with the host app; import these instead of re-hardcoding.
export {
  LIVE_COLOR,
  LIVE_TINT_COLOR,
  LIVE_FOREGROUND_COLOR,
  ROOM_TYPE_META,
  getRoomTypeMeta,
  type BadgedRoomType,
  type RoomTypeMeta,
} from './colors';

// Validation — plain checks, no Zod. The Zod schemas (`ZRoom`, …) are served to
// server consumers from `@syra.fm/sdk/schemas`.
export {
  validateRoom,
  validateRooms,
  validateHouse,
  validateSeries,
  validateRecording,
  validateRecordings,
} from './validation';

// Context
export {
  LiveConfigProvider,
  useLiveConfig,
  type LiveConfig,
  type LiveConfigInternal,
} from './context/LiveConfigContext';
export { LiveRoomProvider, useLiveRoom } from './context/LiveRoomContext';

// Services
export {
  createRoomsService,
  type RoomsServiceInstance,
  type CreateRoomData,
  type PodcastResult,
  type EpisodeListItem,
} from './services/spacesService';
export { RoomSocketService } from './services/spaceSocketService';
export {
  createGetRoomToken,
  type GetRoomTokenFn,
} from './services/livekitService';

// Hooks
export { useRoomConnection } from './hooks/useRoomConnection';
export { useRoomAudio } from './hooks/useRoomAudio';
export { useRoomUsers, getDisplayName, getAvatarUrl } from './hooks/useRoomUsers';
export { useRoomManager } from './hooks/useRoomManager';
export { useActiveSpeakers } from './hooks/useActiveSpeakers';

// Components
export { ROOM_CATEGORIES } from './validation';
export { RoomCard } from './components/RoomCard';
export { RadioNotice } from './components/RadioNotice';
export { LevelBars } from './components/LevelBars';
export { LiveRoomSheet } from './components/LiveRoomSheet';
export { MiniRoomBar, MINI_BAR_HEIGHT } from './components/MiniRoomBar';
export { StreamConfigModal } from './components/StreamConfigModal';
export { StreamConfigPanel } from './components/StreamConfigPanel';
export { InsightsPanel } from './components/InsightsPanel';
export {
  CreateRoomSheet,
  type CreateRoomSheetRef,
  type CreateRoomFormState,
} from './components/CreateRoomSheet';
export { RecordingsPanel } from './components/RecordingsPanel';
export { RecordingCard } from './components/RecordingCard';

// Assets
export { LiveRoomsIcon, LiveRoomsIconActive } from './assets/icons/spaces-icon';
export { SyraIcon, SyraIconActive } from './assets/icons/syra-icon';
