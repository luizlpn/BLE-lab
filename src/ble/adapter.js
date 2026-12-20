/*
 * Seletor de implementação BLE.
 * - Nativo (app Capacitor no iPhone): NativeBleAdapter (plugin, scan + RSSI).
 * - Web (Bluefy/Safari): WebBleAdapter (navigator.bluetooth), igual ao app atual.
 * Detectado por Capacitor.isNativePlatform().
 */
import { Capacitor } from '@capacitor/core';
import { WebBleAdapter } from './web-adapter.js';
import { NativeBleAdapter } from './native-adapter.js';

let _instance = null;

export function getBle() {
  if (_instance) return _instance;
  const native = !!(Capacitor && typeof Capacitor.isNativePlatform === 'function' && Capacitor.isNativePlatform());
  _instance = native ? new NativeBleAdapter() : new WebBleAdapter();
  return _instance;
}

export const isNativeApp = () =>
  !!(Capacitor && typeof Capacitor.isNativePlatform === 'function' && Capacitor.isNativePlatform());
