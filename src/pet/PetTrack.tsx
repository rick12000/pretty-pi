import { useEffect, useRef } from "react";
import type { PetVariant } from "./pet-config";
import { PetEngine } from "./pet-engine";
import "./pet.css";

interface Props {
  enabled: boolean;
  variant: PetVariant;
  isRunning: boolean;
  sendNonce: number;
}

/**
 * Zero-height overlay track anchored to the top horizontal edge of the composer.
 * Completely unmounts and cancels all timers when pets are disabled.
 */
export function PetTrack({ enabled, variant, isRunning, sendNonce }: Props) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<PetEngine | null>(null);
  const lastSendNonceRef = useRef(sendNonce);

  useEffect(() => {
    if (!enabled || !trackRef.current) return;
    const engine = new PetEngine(trackRef.current, { variant, isRunning });
    engineRef.current = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
    // Variant and isRunning updates are pushed via dedicated effects below so
    // the engine plays enter / reading transitions instead of remounting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  useEffect(() => {
    engineRef.current?.setVariant(variant);
  }, [variant]);

  useEffect(() => {
    engineRef.current?.setRunning(isRunning);
  }, [isRunning]);

  useEffect(() => {
    if (sendNonce !== lastSendNonceRef.current) {
      lastSendNonceRef.current = sendNonce;
      engineRef.current?.triggerSend();
    }
  }, [sendNonce]);

  if (!enabled) return null;
  return <div ref={trackRef} className="pet-track" aria-hidden="true" />;
}
