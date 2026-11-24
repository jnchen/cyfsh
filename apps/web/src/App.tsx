import { useEffect, useState } from "react";
import { GuestEphemeralPortal } from "./components/GuestEphemeralPortal";
import { OwnerStudioView } from "./components/OwnerStudioView";
import { parseAppRoute, type ParsedAppRoute } from "./lib/format";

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

  if (route.view === "guest") {
    return (
      <GuestEphemeralPortal
        shareId={route.shareId}
        initialSecret={route.hashSecret}
      />
    );
  }

  return <OwnerStudioView />;
}
