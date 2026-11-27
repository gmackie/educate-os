import { useState, type ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import { studyColumnWidth, studyGutter } from '../study-layout';

/** Keep both children mounted so changing the presentation never resets an answer, selection or media player. */
export function StudyPair({ reading, children }: { reading: ReactNode; children: ReactNode }) {
  const [width, setWidth] = useState(0);
  const { fontScale } = useWindowDimensions();
  const column = children ? studyColumnWidth(width, fontScale) : undefined;
  return <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    style={{ flexDirection: column === undefined ? 'column' : 'row', gap: column === undefined ? 0 : studyGutter }}>
    <View style={{ width: column, minWidth: 0 }}>{reading}</View>
    {children && <View style={{ width: column, minWidth: 0 }}>{children}</View>}
  </View>;
}
