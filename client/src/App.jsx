import { Routes, Route } from "react-router-dom";
import Gallery from "./pages/guest/Gallery.jsx";
import Pay from "./pages/guest/Pay.jsx";
import Download from "./pages/guest/Download.jsx";
import Setup from "./pages/photographer/Setup.jsx";

export default function App() {
  return (
    <Routes>
      <Route path="/event/:eventId" element={<Gallery />} />
      <Route path="/pay/:id" element={<Pay />} />
      <Route path="/download/:id" element={<Download />} />
      <Route path="/photographer/setup" element={<Setup />} />

      {/* Pay aur Download pages agle part mein */}
    </Routes>
  );
}
