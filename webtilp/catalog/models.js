'use strict';

// Calculator model choices and persisted settings defaults.
const { CABLE_DIRECTLINK, CABLE_SILVERLINK, CABLE_GRAYLINK } = require('./devices');

const SETTINGS_DEFAULTS = {
    calcModelSchemaVersion: 2,
    cableModel: 'auto',
    calcModel: 'auto',
    cableTimeout: 50,
    cableDelay: 10,
    language: 'auto',
    convertScriptFiles: true
};

const CABLE_OPTIONS = [
    { value: 'auto', label: 'Auto' },
    { value: CABLE_DIRECTLINK, label: 'DirectLink USB' },
    { value: CABLE_SILVERLINK, label: 'SilverLink (Graph Link USB)' },
    { value: CABLE_GRAYLINK, label: 'GrayLink serial (RS232)' }
];

const SILVERLINK_CALC_VALUES = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 16, 17, 37, 38, 39, 40, 41, 42]);
const DIRECTLINK_CALC_VALUES = new Set([13, 14, 15, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 48, 49, 50]);

const CALC_MODEL_GROUPS = [
    { id: 'z80', label: 'Z80' },
    { id: 'ez80', label: 'eZ80' },
    { id: '68k', label: '68k' },
    { id: 'nspire', label: 'Nspire' },
    { id: 'evo', label: 'Evo' },
    { id: 'accessories', label: 'Accessories', labelKey: 'calc_group_accessories' },
    { id: 'casio', label: 'Casio' },
    { id: 'sharp', label: 'Sharp' },
    { id: 'zero', label: 'Zero' }
];

const CALC_MODEL_OPTIONS = [
    { value: 'auto', label: 'Auto' },
    { value: 'casio-rm7000', label: 'Casio RM-7000 (native OS loader)', group: 'casio' },
    { value: 'casio-rm9000', label: 'Casio RM-9000 (native OS loader)', group: 'casio' },
    { value: 'zero-zgc4', label: 'Zero ZGC4', group: 'zero' },
    { value: 'sharp-auto', label: 'Sharp EL-99xx (auto)', group: 'sharp' },
    { value: 'sharp-el9400', label: 'Sharp EL-9400', group: 'sharp' },
    { value: 'sharp-el9450', label: 'Sharp EL-9450', group: 'sharp' },
    { value: 'sharp-el9600', label: 'Sharp EL-9600', group: 'sharp' },
    { value: 'sharp-el9650', label: 'Sharp EL-9650', group: 'sharp' },
    { value: 'sharp-el9900', label: 'Sharp EL-9900', group: 'sharp' },
    { value: 'sharp-el9900g', label: 'Sharp EL-9900G', group: 'sharp' },
    { value: 'sharp-el9900gsii', label: 'Sharp EL-9900G SII', group: 'sharp' },
    { value: 'sharp-el9950', label: 'Sharp EL-9950', group: 'sharp' },
    { value: 1, label: 'TI-73', group: 'z80' },
    { value: 2, label: 'TI-82', group: 'z80' },
    { value: 3, label: 'TI-83', group: 'z80' },
    { value: 4, label: 'TI-83+', group: 'z80' },
    { value: 5, label: 'TI-84+', group: 'z80' },
    { value: 6, label: 'TI-85', group: 'z80' },
    { value: 7, label: 'TI-86', group: 'z80' },
    { value: 8, label: 'TI-89', group: '68k' },
    { value: 9, label: 'TI-89 Titanium', group: '68k' },
    { value: 10, label: 'TI-92', group: '68k' },
    { value: 11, label: 'TI-92+', group: '68k' },
    { value: 12, label: 'Voyage 200', group: '68k' },
    { value: 13, label: 'TI-84+ USB', group: 'z80' },
    { value: 14, label: 'TI-89 Titanium USB', group: '68k' },
    { value: 15, label: 'TI-Nspire', group: 'nspire' },
    { value: 16, label: 'TI-80', group: 'z80' },
    { value: 17, label: 'TI-84 Plus C', group: 'z80' },
    { value: 18, label: 'TI-84 Plus C USB', group: 'z80' },
    { value: 19, label: 'TI-83 Premium CE', group: 'ez80' },
    { value: 20, label: 'TI-84 Plus CE', group: 'ez80' },
    { value: 21, label: 'TI-82 Advanced', group: 'z80' },
    { value: 22, label: 'TI-84 Plus T', group: 'z80' },
    { value: 23, label: 'TI-Nspire Cradle', group: 'accessories' },
    { value: 24, label: 'TI-Nspire Clickpad', group: 'nspire' },
    { value: 25, label: 'TI-Nspire Clickpad CAS', group: 'nspire' },
    { value: 26, label: 'TI-Nspire Touchpad', group: 'nspire' },
    { value: 27, label: 'TI-Nspire Touchpad CAS', group: 'nspire' },
    { value: 28, label: 'TI-Nspire CX', group: 'nspire' },
    { value: 29, label: 'TI-Nspire CX CAS', group: 'nspire' },
    { value: 30, label: 'TI-Nspire CM-C', group: 'nspire' },
    { value: 31, label: 'TI-Nspire CM-C CAS', group: 'nspire' },
    { value: 32, label: 'TI-Nspire CX II', group: 'nspire' },
    { value: 33, label: 'TI-Nspire CX II CAS', group: 'nspire' },
    { value: 34, label: 'TI-Nspire CX II-T', group: 'nspire' },
    { value: 35, label: 'TI-Nspire CX II-T CAS', group: 'nspire' },
    { value: 36, label: 'TI-82 Advanced Edition Python', group: 'ez80' },
    { value: 37, label: 'TI Presenter', group: 'accessories' },
    { value: 38, label: 'CBL', group: 'accessories' },
    { value: 39, label: 'CBR', group: 'accessories' },
    { value: 40, label: 'CBL2', group: 'accessories' },
    { value: 41, label: 'CBR2', group: 'accessories' },
    { value: 42, label: 'LabPro', group: 'accessories' },
    { value: 48, label: 'TI-84 Evo', group: 'evo' },
    { value: 49, label: 'TI-84 Evo-T', group: 'evo' },
    { value: 50, label: 'TI-83 Evo', group: 'evo' }
];

module.exports = {
    CALC_MODEL_GROUPS,
    SETTINGS_DEFAULTS,
    CABLE_OPTIONS,
    SILVERLINK_CALC_VALUES,
    DIRECTLINK_CALC_VALUES,
    CALC_MODEL_OPTIONS
};
