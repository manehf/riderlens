import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";

import { buildQrSvgPath } from "../services/qrMatrix";

type QrCodeSvgProps = {
  value: string;
  size?: number;
  quietZoneModules?: number;
  color?: string;
  backgroundColor?: string;
};

export function QrCodeSvg({
  value,
  size = 216,
  quietZoneModules = 3,
  color = "#101411",
  backgroundColor = "#ffffff"
}: QrCodeSvgProps) {
  const matrix = useMemo(() => buildQrSvgPath(value), [value]);
  const total = matrix.size + quietZoneModules * 2;

  return (
    <View style={[styles.wrap, { width: size, height: size, backgroundColor }]}>
      <Svg width={size} height={size} viewBox={`0 0 ${total} ${total}`}>
        <Rect x={0} y={0} width={total} height={total} fill={backgroundColor} />
        <Path d={matrix.path} fill={color} transform={`translate(${quietZoneModules}, ${quietZoneModules})`} />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden"
  }
});
