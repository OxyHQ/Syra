import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

const BAR_COUNT = 4;
const REST_HEIGHT = 0.25;

interface LevelBarProps {
  index: number;
  active: boolean;
  height: number;
  color: string;
}

function LevelBar({ index, active, height, color }: LevelBarProps) {
  const level = useSharedValue(REST_HEIGHT);

  useEffect(() => {
    if (active) {
      // Each bar moves on its own beat, so the row reads as a level meter.
      level.value = withDelay(
        index * 90,
        withRepeat(
          withTiming(1, { duration: 320 + index * 70, easing: Easing.inOut(Easing.quad) }),
          -1,
          true,
        ),
      );
    } else {
      level.value = withTiming(REST_HEIGHT, { duration: 180 });
    }
  }, [active, index, level]);

  const style = useAnimatedStyle(() => ({ height: Math.max(2, level.value * height) }));
  return <Animated.View style={[styles.bar, { backgroundColor: color }, style]} />;
}

/**
 * A small level indicator for a room's audio: its bars move while audio is actually
 * arriving (`active`) and rest flat otherwise, so a room that is connected but silent
 * does not look like one that is playing.
 */
export const LevelBars = React.memo(function LevelBars({
  active,
  color = '#FFFFFF',
  height = 16,
  testID,
}: {
  active: boolean;
  color?: string;
  height?: number;
  testID?: string;
}) {
  return (
    <View
      testID={testID}
      accessibilityRole="image"
      accessibilityLabel={active ? 'Audio playing' : 'No audio'}
      style={[styles.row, { height }]}
    >
      {Array.from({ length: BAR_COUNT }, (_, index) => (
        <LevelBar key={index} index={index} active={active} height={height} color={color} />
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 2 },
  bar: { width: 3, borderRadius: 1.5 },
});
