import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import api from "../../api/axios.js";

export default function Download() {
  const { id } = useParams();
  const [photos, setPhotos] = useState([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const guestId = localStorage.getItem("guestId");

    api
      .get(`/api/downloads/${id}`, { params: { guestId } })
      .then((res) => setPhotos(res.data.photos))
      .catch((err) => {
        const data = err.response?.data;
        if (err.response?.status === 402) {
          setError(`Payment confirm nahi hua (status: ${data?.status})`);
        } else if (err.response?.status === 403) {
          setError("Ye payment request aapki nahi hai");
        } else {
          setError("Photos load nahi hui");
        }
      })
      .finally(() => setLoading(false));
  }, [id]);

  // cross-origin image ke liye <a download> kaam nahi karta, isliye blob se download
  const downloadOne = async (url, index) => {
    const res = await fetch(url);
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `photo-${index + 1}.jpg`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const downloadAll = async () => {
    for (let i = 0; i < photos.length; i++) {
      await downloadOne(photos[i].url, i);
    }
  };

  if (loading) return <p style={{ padding: 20 }}>Loading...</p>;
  if (error) return <p style={{ padding: 20, color: "red" }}>{error}</p>;

  return (
    <div style={{ maxWidth: 900, margin: "0 auto", padding: 20 }}>
      <h2>🎉 Aapki photos ({photos.length})</h2>
      <button onClick={downloadAll} style={{ padding: "10px 20px", marginBottom: 16 }}>
        Sab download karo
      </button>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 12 }}>
        {photos.map((p, i) => (
          <div key={p._id}>
            <img src={p.url} alt="" style={{ width: "100%", borderRadius: 8 }} />
            <button onClick={() => downloadOne(p.url, i)} style={{ width: "100%", marginTop: 6 }}>
              Download
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}