import { beforeEach, describe, expect, mock, test } from 'bun:test';
import React from 'react';

function host(name: string) {
  const Component = (props: Record<string, unknown>) => React.createElement(name, props);
  Component.displayName = name;
  return Component;
}
const openURL = mock(async (_url: string) => {});
mock.module('react-native', () => ({
  View: host('View'),
  Text: host('Text'),
  TextInput: host('TextInput'),
  TouchableOpacity: host('TouchableOpacity'),
  // Bun keeps one module mock per process, so every test file that stands in for
  // react-native declares all the primitives the others' components import.
  ScrollView: host('ScrollView'),
  Image: host('Image'),
  FlatList: host('FlatList'),
  StyleSheet: { create: <T,>(styles: T) => styles },
  AccessibilityInfo: { announceForAccessibility: () => {} },
  Linking: { openURL: (url: string) => openURL(url) },
}));

const toast = Object.assign(
  mock((_m: string) => {}),
  { success: mock((_m: string) => {}), error: mock((_m: string) => {}) },
);
const requestRadioRemoval = mock(async (_id: string, _reason: string) => true);
const theme = {
  colors: {
    text: '#111',
    textSecondary: '#555',
    textTertiary: '#999',
    background: '#fff',
    backgroundSecondary: '#eee',
    card: '#fff',
    border: '#ddd',
    primary: '#06f',
  },
};
let translate: ((key: string, options?: Record<string, string | number>) => string) | undefined;
mock.module('../context/LiveConfigContext', () => ({
  useLiveConfig: () => ({
    useTheme: () => theme,
    roomsService: { requestRadioRemoval },
    toast,
    t: translate,
  }),
}));

const { act, create } = await import('react-test-renderer');
const { RadioNotice } = await import('./RadioNotice');

const quiet = console.error;
console.error = (...args: unknown[]) => {
  if (String(args[0]).includes('react-test-renderer is deprecated')) return;
  quiet(...args);
};
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Renderer = ReturnType<typeof create>;
type Node = Renderer['root'];
const radio = {
  id: 'station-1',
  stationName: 'Radio Ejemplo',
  officialSiteUrl: 'https://radio.example.org',
};

function textOf(node: Node | string): string {
  if (typeof node === 'string') return node;
  return (node.children as (Node | string)[]).map(textOf).join('');
}

async function render() {
  let renderer!: Renderer;
  await act(async () => {
    renderer = create(<RadioNotice radio={radio} />);
  });
  const button = (label: string) =>
    renderer.root.find(
      (n) =>
        typeof n.type !== 'string' &&
        typeof n.props.onPress === 'function' &&
        textOf(n).includes(label),
    );
  return { renderer, button };
}

beforeEach(() => {
  translate = undefined;
  for (const m of [openURL, requestRadioRemoval, toast.success, toast.error]) m.mockClear();
  requestRadioRemoval.mockImplementation(async () => true);
});

describe('RadioNotice', () => {
  test('says whose broadcast it is and that it is played from the station website', async () => {
    const { renderer } = await render();
    expect(textOf(renderer.root)).toContain(
      'Official broadcast from Radio Ejemplo, played from its website',
    );
  });

  test("uses the host's translation, with the station filled in", async () => {
    translate = (key, options) =>
      key === 'agora.radio.label'
        ? `Emisión oficial de ${options?.station}, reproducida desde su web`
        : key;
    const { renderer } = await render();
    expect(textOf(renderer.root)).toContain(
      'Emisión oficial de Radio Ejemplo, reproducida desde su web',
    );
  });

  test("links to the station's official site", async () => {
    const { button } = await render();
    const link = button('Official site');
    expect(link.props.accessibilityRole).toBe('link');
    await act(async () => link.props.onPress());
    expect(openURL).toHaveBeenCalledWith('https://radio.example.org');
  });

  test('sends a removal request with the reason, and thanks the person', async () => {
    const { renderer, button } = await render();
    await act(async () => button('Request removal').props.onPress());

    const input = renderer.root.find((n) => typeof n.type !== 'string' && !!n.props.onChangeText);
    expect(button('Send').props.disabled).toBe(true);
    await act(async () => input.props.onChangeText('We are the station and do not authorise it'));
    await act(async () => button('Send').props.onPress());

    expect(requestRadioRemoval).toHaveBeenCalledWith(
      'station-1',
      'We are the station and do not authorise it',
    );
    expect(toast.success).toHaveBeenCalledTimes(1);
  });

  test('tells the person when the request could not be sent, and keeps the form', async () => {
    requestRadioRemoval.mockImplementation(async () => false);
    const { renderer, button } = await render();
    await act(async () => button('Request removal').props.onPress());
    const input = renderer.root.find((n) => typeof n.type !== 'string' && !!n.props.onChangeText);
    await act(async () => input.props.onChangeText('reason'));
    await act(async () => button('Send').props.onPress());

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(button('Send')).toBeDefined();
  });
});
