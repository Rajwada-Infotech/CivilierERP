// If a screen crashes, show a calm "Something went wrong" with a Reload button instead of a blank app, and report it.
import React from "react";
import { View } from "react-native";
import * as Updates from "expo-updates";
import { Body, Key, TitleText } from "@/components/sheet/Sheet";
import { sheet as S } from "@/theme/colors";
import { reportError } from "@/services/errorReport";

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    const e = new Error(error.message);
    e.stack = `${error.stack ?? ""}\n--- component ---${info.componentStack ?? ""}`;
    void reportError(e, { fatal: true, screen: "render" });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 28, gap: 12, backgroundColor: S.paper }}>
        <TitleText size={20}>Something went wrong</TitleText>
        <Body size={13} color={S.graphite} style={{ textAlign: "center" }}>The problem has been reported. Reload the app to continue — you stay signed in.</Body>
        <Key tone="ink" label="Reload" onPress={() => { Updates.reloadAsync().catch(() => this.setState({ failed: false })); }} />
      </View>
    );
  }
}
