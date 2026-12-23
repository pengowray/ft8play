// Finds the USB sound card of a QRP Labs QMX among the browser's audio devices. The browser only gives
// the devices' names after microphone permission.

/**
 * @param {MediaDeviceInfo[]} devices
 * @param {'audioinput' | 'audiooutput'} kind
 * @returns {MediaDeviceInfo[]} more than one if two QMXs are plugged in
 */
export function findQmxs(devices, kind) {
    // "default" and "communications" (Windows) stand for a device that can change later.
    return devices.filter((d) => d.kind === kind && !['', 'default', 'communications'].includes(d.deviceId)
        && /\bQMX\b/i.test(d.label) && !/\bmonitor\b/i.test(d.label));
}

/** The audio inputs of the QMXs that are plugged in. Asks for microphone permission if needed. */
export async function findQmxInputs(mediaDevices = navigator.mediaDevices) {
    let devices = await mediaDevices.enumerateDevices();
    if (!devices.some((d) => d.kind === 'audioinput' && d.label)) {
        const stream = await mediaDevices.getUserMedia({ audio: true });
        devices = await mediaDevices.enumerateDevices();
        stream.getTracks().forEach((t) => t.stop());
    }
    return findQmxs(devices, 'audioinput');
}
