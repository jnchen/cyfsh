import { useEffect, useState } from "react";
import { GuestEphemeralPortal } from "./components/GuestEphemeralPortal";
import { OwnerStudioView } from "./components/OwnerStudioView";
import { parseAppRoute, type ParsedAppRoute } from "./lib/format";
import { I18nProvider } from "./lib/i18n";

export function App() {
  const [route, setRoute] = useState<ParsedAppRoute>(() => parseAppRoute(window.location));

  useEffect(() => {
    const syncRoute = () => setRoute(parseAppRoute(window.location));
    window.addEventListener("popstate", syncRoute);
    window.addEventListener("hashchange", syncRoute);
    return () => {
      window.removeEventListener("popstate", syncRoute);
      window.removeEventListener("hashchange", syncRoute);
    };
  }, []);

  return (
    <I18nProvider>
      {route.view === "guest" ? (
        <GuestEphemeralPortal
          shareId={route.shareId}
          initialSecret={route.hashSecret}
        />
      ) : (
        <OwnerStudioView />
      )}
    </I18nProvider>
  );
}
