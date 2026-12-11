import { useEffect, useState } from "react";
import {
  addConductor,
  addPublisher,
  fetchConductors,
  fetchPublishers,
  removeConductor,
  removePublisher,
  updateConductorPhone,
} from "../api";
import { invalidateNameCaches } from "../lists";
import type { Conductor, Publisher } from "../types";
import { friendlyError } from "../errors";

/** '01012345678' -> '010-1234-5678' 자동 포맷팅 */
function formatKoreanPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    if (digits.startsWith("02")) {
      return `${digits.slice(0, 2)}-${digits.slice(2, 6)}-${digits.slice(6)}`;
    }
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  return raw.trim();
}

export default function NameManager({ onBack }: { onBack: () => void }) {
  const [conductors, setConductors] = useState<Conductor[]>([]);
  const [publishers, setPublishers] = useState<Publisher[]>([]);
  const [newCond, setNewCond] = useState("");
  const [newPub, setNewPub] = useState("");
  const [editingPhoneId, setEditingPhoneId] = useState<string | null>(null);
  const [phoneInput, setPhoneInput] = useState("");
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [pubError, setPubError] = useState("");
  const [pubMsg, setPubMsg] = useState("");
  const [busy, setBusy] = useState(false);

  async function reload() {
    const [cs, ps] = await Promise.all([fetchConductors(), fetchPublishers()]);
    setConductors(cs);
    setPublishers(ps);
    invalidateNameCaches();
  }

  useEffect(() => {
    reload().catch((e) => setError(friendlyError(e)));
  }, []);

  async function run(
    op: () => Promise<string | void>,
    fallbackOkMsg: string,
    target: "cond" | "pub" = "cond"
  ): Promise<boolean> {
    setBusy(true);
    setError("");
    setMsg("");
    setPubError("");
    setPubMsg("");
    try {
      const resultMsg = await op();
      await reload();
      const finalMsg = typeof resultMsg === "string" && resultMsg ? resultMsg : fallbackOkMsg;
      if (target === "pub") setPubMsg(finalMsg);
      else setMsg(finalMsg);
      setBusy(false);
      return true;
    } catch (e) {
      const errText = friendlyError(e);
      if (target === "pub") setPubError(errText);
      else setError(errText);
      setBusy(false);
      return false;
    }
  }

  async function addC() {
    const name = newCond.trim();
    if (!name) return;
    const ok = await run(async () => {
      const res = await addConductor(name);
      return res === "restored"
        ? `숨겨져 있던 인도자 '${name}'이(가) 명단에 다시 복구되었습니다.`
        : `인도자 '${name}'이(가) 추가되었습니다.`;
    }, "", "cond");
    if (ok) setNewCond("");
  }

  async function addP() {
    const name = newPub.trim();
    if (!name) return;
    const ok = await run(async () => {
      const res = await addPublisher(name);
      return res === "restored"
        ? `숨겨져 있던 전도인 '${name}'이(가) 명단에 다시 복구되었습니다.`
        : `전도인 '${name}'이(가) 추가되었습니다.`;
    }, "", "pub");
    if (ok) setNewPub("");
  }

  async function delC(c: Conductor) {
    if (!window.confirm(`인도자 '${c.name}'을(를) 삭제할까요?`)) return;
    await run(async () => {
      const r = await removeConductor(c.id);
      return r === "hidden"
        ? `'${c.name}'은 기록이 있어 목록에서 숨김 처리했습니다.`
        : `'${c.name}' 삭제됨`;
    }, "", "cond");
  }

  async function delP(p: Publisher) {
    if (!window.confirm(`전도인 '${p.name}'을(를) 삭제할까요?`)) return;
    await run(async () => {
      const r = await removePublisher(p.id);
      return r === "hidden"
        ? `'${p.name}'은 기록이 있어 목록에서 숨김 처리했습니다.`
        : `'${p.name}' 삭제됨`;
    }, "", "pub");
  }

  async function savePhone(c: Conductor) {
    const formatted = formatKoreanPhone(phoneInput);
    const ok = await run(
      () => updateConductorPhone(c.id, formatted),
      formatted
        ? `'${c.name}' 인도자 전화번호가 ${formatted}(으)로 저장되었습니다.`
        : `'${c.name}' 인도자 전화번호가 삭제되었습니다.`,
      "cond"
    );
    if (ok) {
      setEditingPhoneId(null);
      setPhoneInput("");
    }
  }

  return (
    <div>
      <button className="btn-line" onClick={onBack}>
        ← 관리자 화면으로
      </button>
      <h2 className="section-title">명단 관리</h2>
      <div className="notice">
        이름을 추가하거나 삭제합니다. 방문·배정 기록이 있는 사람은 완전히 지워지지
        않고 <b>목록에서만 숨겨집니다</b> (기록 보존).
      </div>
      {error && <div className="error-msg">{error}</div>}
      {msg && <div className="notice">{msg}</div>}

      <div className="section-title">봉사 인도자 ({conductors.length}명)</div>
      <div className="row" style={{ marginBottom: 8 }}>
        <input
          type="text"
          value={newCond}
          onChange={(e) => setNewCond(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !busy && addC()}
          placeholder="인도자 이름 추가"
        />
        <button className="btn-primary" style={{ width: "auto", flexShrink: 0 }} disabled={busy || !newCond.trim()} onClick={addC}>
          추가
        </button>
      </div>
      {conductors.map((c) => {
        const isEditingPhone = editingPhoneId === c.id;
        return (
          <div key={c.id} className="card-item" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
            <div className="row-between" style={{ alignItems: "center", gap: 8 }}>
              <div>
                <span className="name">{c.name}</span>
                {c.phone && (
                  <span
                    className="muted"
                    style={{ marginLeft: 8, fontSize: 13, fontWeight: 600 }}
                  >
                    📞 {c.phone}
                  </span>
                )}
              </div>
              <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                <button
                  className="btn-line"
                  style={{ padding: "5px 9px", minHeight: 0, fontSize: 12 }}
                  disabled={busy}
                  onClick={() => {
                    if (isEditingPhone) {
                      setEditingPhoneId(null);
                      setPhoneInput("");
                    } else {
                      setEditingPhoneId(c.id);
                      setPhoneInput(c.phone ?? "");
                      setError("");
                      setMsg("");
                    }
                  }}
                >
                  {isEditingPhone ? "닫기" : c.phone ? "번호 수정" : "📞 번호"}
                </button>
                <button
                  className="btn-line"
                  style={{
                    padding: "5px 9px",
                    minHeight: 0,
                    fontSize: 12,
                    color: "var(--c-danger)",
                    borderColor: "var(--c-danger)",
                  }}
                  disabled={busy}
                  onClick={() => delC(c)}
                >
                  삭제
                </button>
              </div>
            </div>
            {isEditingPhone && (
              <div className="row" style={{ gap: 6 }}>
                <input
                  type="tel"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && savePhone(c)}
                  placeholder="010-1234-5678 (비우면 번호 삭제)"
                  style={{ flex: 1 }}
                  autoFocus
                />
                <button
                  className="btn-primary"
                  style={{ width: "auto", padding: "6px 12px", minHeight: 0, fontSize: 13 }}
                  disabled={busy}
                  onClick={() => savePhone(c)}
                >
                  저장
                </button>
              </div>
            )}
          </div>
        );
      })}

      <div className="section-title">전도인 ({publishers.length}명)</div>
      {pubError && <div className="error-msg">{pubError}</div>}
      {pubMsg && <div className="notice">{pubMsg}</div>}
      <div className="row" style={{ marginBottom: 8 }}>
        <input
          type="text"
          value={newPub}
          onChange={(e) => setNewPub(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !busy && addP()}
          placeholder="전도인 이름 추가"
        />
        <button className="btn-primary" style={{ width: "auto", flexShrink: 0 }} disabled={busy || !newPub.trim()} onClick={addP}>
          추가
        </button>
      </div>
      {publishers.map((p) => (
        <div key={p.id} className="card-item">
          <span className="name">{p.name}</span>
          <button
            className="btn-line"
            style={{ color: "var(--c-danger)", borderColor: "var(--c-danger)", flexShrink: 0 }}
            disabled={busy}
            onClick={() => delP(p)}
          >
            삭제
          </button>
        </div>
      ))}
    </div>
  );
}
