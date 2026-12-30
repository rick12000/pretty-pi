import { useEffect, useRef, useState } from "react";
import { PetEngine } from "./pet-engine";
import "./pet.css";

interface Props {
  enabled: boolean;
  isRunning: boolean;
  sendNonce: number;
}

/**
 * Zero-height overlay track anchored to the top horizontal edge of the composer.
 * Fades in on enable, fades out cleanly before unmounting on disable.
 */
export function PetTrack({ enabled, isRunning, sendNonce }: Props) {
  const [mounted, setMounted] = useState(enabled);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<PetEngine | null>(null);
  const lastSendNonceRef = useRef(sendNonce);

  useEffect(() => {
    if (enabled) {
      setMounted(true);
      return;
    }
    const engine = engineRef.current;
    if (!engine) {
      setMounted(false);
      return;
    }
    engine.fadeOut(() => setMounted(false));
  }, [enabled]);

  useEffect(() => {
    if (!mounted || !trackRef.current) return;
    const engine = new PetEngine(trackRef.current, { isRunning });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
    // isRunning updates are forwarded below to avoid remounting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted]);

  useEffect(() => {
    engineRef.current?.setRunning(isRunning);
  }, [isRunning]);

  useEffect(() => {
    if (sendNonce !== lastSendNonceRef.current) {
      lastSendNonceRef.current = sendNonce;
      engineRef.current?.triggerSend();
    }
  }, [sendNonce]);

  if (!mounted) return null;
  return <div ref={trackRef} className="pet-track" aria-hidden="true" />;
}
