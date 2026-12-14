import type { ArmState, RobotState } from "hebbian-rua";
import sharp from "sharp";

// RUA's SO-101 assembly reports the gripper separately from its five arm joints.
const armJointCount = 5;

export function hasJointFeedback(state: RobotState, arm: ArmState): boolean {
  if (state.joint_names.length !== armJointCount || arm.measured_joints.length !== armJointCount) return false;
  const names = state.joint_names.map(name => name.trim());
  return new Set(names).size === armJointCount &&
    names.every((name, index) => name.length > 0 && Number.isFinite(arm.measured_joints[index]));
}

// Match RUA's simulator frame byte cap and allow up to a 4K camera frame.
const maxJpegBytes = 8 * 1024 * 1024;
const maxPixels = 4096 * 2160;

// Some decoders recover even an empty scan as a grey thumbnail. Skip the
// length-delimited header segments, including any embedded EXIF thumbnail.
function hasScanData(bytes: Buffer): boolean {
  let offset = 2;
  while (offset < bytes.length - 2 && bytes[offset] === 0xff) {
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (offset + 2 > bytes.length) return false;
    const length = bytes.readUInt16BE(offset);
    if (length < 2) return false;
    offset += length;
    if (marker === 0xda) return offset < bytes.length - 2;
  }
  return false;
}

export async function validJpeg(data: string): Promise<boolean> {
  if (!data || data.length % 4 !== 0 || data.length > 4 * Math.ceil(maxJpegBytes / 3)) return false;
  const bytes = Buffer.from(data, "base64");
  // Buffer.from silently ignores invalid base64 characters and padding.
  if (bytes.length < 5 || bytes.length > maxJpegBytes || bytes.toString("base64") !== data ||
      bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9 || !hasScanData(bytes)) {
    return false;
  }
  try {
    // Metadata and end markers alone cannot establish an intact scan. Decode
    // asynchronously so a stop request can still be handled during validation.
    await sharp(bytes, { failOn: "warning", limitInputPixels: maxPixels, ignoreIcc: true })
      .timeout({ seconds: 2 }).greyscale().raw().toBuffer();
    return true;
  } catch {
    return false;
  }
}
