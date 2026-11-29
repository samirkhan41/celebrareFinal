import { Routes, Route, Navigate } from "react-router-dom";
import Gallery from "./pages/guest/Gallery.jsx";
import Pay from "./pages/guest/Pay.jsx";
import Download from "./pages/guest/Download.jsx";
import Setup from "./pages/photographer/Setup.jsx";
import Dashboard from "./pages/photographer/Dashboard.jsx";

function HomeRedirect() {
  const existingPhotographerId = localStorage.getItem("photographerId")?.trim();
  return (
    <Navigate
      to={existingPhotographerId ? "/photographer/dashboard" : "/photographer/setup"}
      replace
    />
  );
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<HomeRedirect />} />
      <Route path="/event/:eventId" element={<Gallery />} />
      <Route path="/pay/:id" element={<Pay />} />
      <Route path="/download/:id" element={<Download />} />
      <Route path="/photographer/setup" element={<Setup />} />
      <Route path="/photographer/dashboard" element={<Dashboard />} />
    </Routes>
  );
}
