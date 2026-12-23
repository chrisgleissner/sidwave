// SPDX-License-Identifier: GPL-2.0-or-later
// Copyright (C) 2025-2026 Christian Gleissner
// See LICENSE-EXCEPTION.md for the SIDWave Player Exception.
// The SID Factory II drivers 12 to 16 by major version.

import { DRIVER_12 } from "./driver12.js";
import { DRIVER_13 } from "./driver13.js";
import { DRIVER_14 } from "./driver14.js";
import { DRIVER_15, DRIVER_16 } from "./driver15.js";
import type { Sf2DriverDescription } from "./model.js";

export { importDriverSong } from "./import.js";

const DRIVERS: readonly Sf2DriverDescription[] = [DRIVER_12, DRIVER_13, DRIVER_14, DRIVER_15, DRIVER_16];

/** The description of driver `major`; undefined for driver 11, NP20 and unknown drivers. */
export function driverDescription(major: number): Sf2DriverDescription | undefined {
  return DRIVERS.find((driver) => driver.major === major);
}
