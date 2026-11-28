/* Hey EMACS -*- linux-c -*- */
/* $Id$ */

/*  libtifiles - file format library, a part of the TiLP project
 *  Copyright (C) 1999-2005  Romain Lievin
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with this program; if not, write to the Free Software Foundation,
 *  Inc., 51 Franklin Street, Fifth Floor, Boston, MA 02110-1301 USA
 */

#include <stdio.h>
#include <string.h>
#include "tifiles.h"
#include "gettext.h"
#include "logging.h"
#include "internal.h"
#include "typesxx.h"
#include "error.h"
#include "rwfile.h"


typedef struct
{
  uint8_t id;
  uint8_t owners;
  const char *type;
  const char *desc;
} AccessoryType;

enum
{
  ACCESSORY_CBL2 = 1,
  ACCESSORY_TIPRESENTER = 2,
};

static const AccessoryType ACCESSORY_TYPES[] =
{
  { 0x07, ACCESSORY_CBL2,                         "STR",     N_("String") },
  { 0x08, ACCESSORY_CBL2,                         "LIST",    N_("List") },
  { 0x0A, ACCESSORY_CBL2,                         "SETUP",   N_("Setup") },
  { 0x0D, ACCESSORY_CBL2,                         "DATA",    N_("Normal data list") },
  { 0x1F, ACCESSORY_CBL2 | ACCESSORY_TIPRESENTER, "DIR",     N_("Full Directory") },
  { 0x23, ACCESSORY_CBL2 | ACCESSORY_TIPRESENTER, "AMS",     N_("OS upgrade") },
  { 0x29, ACCESSORY_CBL2,                         "APPL",    N_("User Flash Application") },
  { 0x2A, ACCESSORY_CBL2,                         "ARCHIVE", N_("Archive record") },
  { 0xF0, ACCESSORY_CBL2 | ACCESSORY_TIPRESENTER, "INFO",    N_("Information") },
};

static uint8_t accessory_owner_mask(CalcModel model)
{
  switch (model)
  {
  case CALC_CBL2:
  case CALC_LABPRO:
  case CALC_LABPRO_USB:
    return ACCESSORY_CBL2;
  case CALC_TIPRESENTER:
    return ACCESSORY_TIPRESENTER;
  default:
    return 0;
  }
}

static const AccessoryType *accessory_type_info(CalcModel model, uint8_t id)
{
  const uint8_t owner = accessory_owner_mask(model);
  for (const AccessoryType &type : ACCESSORY_TYPES)
  {
    if (type.id == id && (type.owners & owner)) return &type;
  }
  return nullptr;
}

static const AccessoryType *accessory_type_info(CalcModel model, const char *name)
{
  const uint8_t owner = accessory_owner_mask(model);
  for (const AccessoryType &type : ACCESSORY_TYPES)
  {
    if ((type.owners & owner) && !strcmp(type.type, name)) return &type;
  }
  return nullptr;
}


/********************************/
/* Calculator independent types */
/********************************/

static const char *evo_byte2type(uint8_t data)
{
	switch (data)
	{
	case 0: return "REAL";
	case 1: return "LIST";
	case 2: return "PRGM";
	case 3: return "GDB";
	case 4: return "PIC";
	case 5: return "IMAGE";
	case 6: return "MAT";
	case 7: return "EQU";
	case 8: return "APPV";
	case 9: return "GRP";
	case 10: return "STR";
	case 11: return "APPL";
	case 12: return "WINDW";
	case 13: return "ZSTO";
	case 14: return "TABLE";
	case 15: return "PYTHON";
	case 18: return "MPY";
	default: return "";
	}
}

static uint8_t evo_type2byte(const char *s)
{
	if (s == nullptr) return 0;
	if (!g_ascii_strcasecmp(s, "REAL") || !g_ascii_strcasecmp(s, "CPLX")) return 0;
	if (!g_ascii_strcasecmp(s, "LIST")) return 1;
	if (!g_ascii_strcasecmp(s, "PRGM") || !g_ascii_strcasecmp(s, "PPRGM")) return 2;
	if (!g_ascii_strcasecmp(s, "GDB")) return 3;
	if (!g_ascii_strcasecmp(s, "PIC")) return 4;
	if (!g_ascii_strcasecmp(s, "IMAGE")) return 5;
	if (!g_ascii_strcasecmp(s, "MAT")) return 6;
	if (!g_ascii_strcasecmp(s, "EQU")) return 7;
	if (!g_ascii_strcasecmp(s, "APPV")) return 8;
	if (!g_ascii_strcasecmp(s, "GRP")) return 9;
	if (!g_ascii_strcasecmp(s, "STR")) return 10;
	if (!g_ascii_strcasecmp(s, "APPL")) return 11;
	if (!g_ascii_strcasecmp(s, "WINDW")) return 12;
	if (!g_ascii_strcasecmp(s, "ZSTO")) return 13;
	if (!g_ascii_strcasecmp(s, "TABLE")) return 14;
	if (!g_ascii_strcasecmp(s, "PYTHON")) return 15;
	if (!g_ascii_strcasecmp(s, "MPY")) return 18;
	return 8;
}

static const char *evo_byte2fext(uint8_t data)
{
	switch (data)
	{
	case 0: return "8xn2";
	case 1: return "8xl2";
	case 2: return "8xp2";
	case 3: return "8xd2";
	case 4: return "8ci2";
	case 5: return "8ca2";
	case 6: return "8xm2";
	case 7: return "8xy2";
	case 8: return "8xv2";
	case 9: return "8xg2";
	case 10: return "8xs2";
	case 11: return "8ek2";
	case 12: return "8xw2";
	case 13: return "8xz2";
	case 14: return "8xt2";
	case 15: return "8xpy2";
	case 18: return "8mp2";
	default: return "8x?2";
	}
}

static uint8_t evo_fext2byte(const char *s)
{
	if (s == nullptr) return 8;
	if (!g_ascii_strcasecmp(s, "8xn2")) return 0;
	if (!g_ascii_strcasecmp(s, "8xl2")) return 1;
	if (!g_ascii_strcasecmp(s, "8xp2")) return 2;
	if (!g_ascii_strcasecmp(s, "8xd2")) return 3;
	if (!g_ascii_strcasecmp(s, "8ci2")) return 4;
	if (!g_ascii_strcasecmp(s, "8ca2")) return 5;
	if (!g_ascii_strcasecmp(s, "8xm2")) return 6;
	if (!g_ascii_strcasecmp(s, "8xy2")) return 7;
	if (!g_ascii_strcasecmp(s, "8xv2")) return 8;
	if (!g_ascii_strcasecmp(s, "8xg2")) return 9;
	if (!g_ascii_strcasecmp(s, "8xs2")) return 10;
	if (!g_ascii_strcasecmp(s, "8ek2")) return 11;
	if (!g_ascii_strcasecmp(s, "8xw2")) return 12;
	if (!g_ascii_strcasecmp(s, "8xz2")) return 13;
	if (!g_ascii_strcasecmp(s, "8xt2")) return 14;
	if (!g_ascii_strcasecmp(s, "8xpy2")) return 15;
	if (!g_ascii_strcasecmp(s, "8mp2")) return 18;
	return 8;
}

static const char *evo_byte2desc(uint8_t data)
{
	switch (data)
	{
	case 0: return N_("Real");
	case 1: return N_("List");
	case 2: return N_("Program");
	case 3: return N_("GDB");
	case 4: return N_("Picture");
	case 5: return N_("Image");
	case 6: return N_("Matrix");
	case 7: return N_("Equation");
	case 8: return N_("App Var");
	case 9: return N_("Group Var");
	case 10: return N_("String");
	case 11: return N_("Application");
	case 12: return N_("Window Setup");
	case 13: return N_("Zoom");
	case 14: return N_("Table Setup");
	case 15: return N_("Python Script");
	case 18: return N_("Python Module");
	default: return N_("Unknown");
	}
}

#define evo_byte2icon evo_byte2type

/**
 * tifiles_vartype2string:
 * @model: a calculator model.
 * @data: a type ID.
 *
 * Returns the type of variable (REAL, EQU, PRGM, ...).
 *
 * Return value: a string like "REAL".
 **/
const char *TICALL tifiles_vartype2string(CalcModel model, uint8_t data)
{
  if (accessory_owner_mask(model))
  {
    const AccessoryType *type = accessory_type_info(model, data);
    return type ? type->type : "";
  }
  switch (model) 
  {
#ifndef DISABLE_TI8X
  case CALC_TI73:
    return tixx_byte2type(TI73_CONST, TI73_MAXTYPES, data);
  case CALC_TI82:
    return tixx_byte2type(TI82_CONST, TI82_MAXTYPES, data);
  case CALC_TI83:
  case CALC_CBL:
  case CALC_CBR:
    return tixx_byte2type(TI83_CONST, TI83_MAXTYPES, data);
  case CALC_TI83P:
  case CALC_CBL2:
  case CALC_CBR2:
  case CALC_LABPRO:
    return ti83p_byte2type(data);
  case CALC_TI84P:
  case CALC_TI84P_USB:
    return ti84p_byte2type(data);
  case CALC_TI82A_USB:
    return ti82a_byte2type(data);
  case CALC_TI84PT_USB:
    return ti84pt_byte2type(data);
  case CALC_TI84PC:
  case CALC_TI84PC_USB:
    return ti84pc_byte2type(data);
  case CALC_TI83PCE_USB:
    return ti83pce_byte2type(data);
  case CALC_TI84PCE_USB:
    return ti84pce_byte2type(data);
  case CALC_TI82AEP_USB:
    return ti82aep_byte2type(data);
  case CALC_TI84EVO_USB:
  case CALC_TI83EVO_USB:
  case CALC_TI84EVOT_USB:
    return evo_byte2type(data);
  case CALC_TI85:
    return tixx_byte2type(TI85_CONST, TI85_MAXTYPES, data);
  case CALC_TI86:
    return tixx_byte2type(TI86_CONST, TI86_MAXTYPES, data);
#endif
#ifndef DISABLE_TI9X
  case CALC_TI89:
    return ti89_byte2type(data);
  case CALC_TI89T:
  case CALC_TI89T_USB:
    return ti89t_byte2type(data);
  case CALC_TI92:
    return ti92_byte2type(data);
  case CALC_TI92P:
    return ti92p_byte2type(data);
  case CALC_V200:
    return v200_byte2type(data);
#endif
  case CALC_NSPIRE:
  case CALC_NSPIRE_CRADLE:
  case CALC_NSPIRE_CLICKPAD:
  case CALC_NSPIRE_CLICKPAD_CAS:
  case CALC_NSPIRE_TOUCHPAD:
  case CALC_NSPIRE_TOUCHPAD_CAS:
  case CALC_NSPIRE_CX:
  case CALC_NSPIRE_CX_CAS:
  case CALC_NSPIRE_CMC:
  case CALC_NSPIRE_CMC_CAS:
  case CALC_NSPIRE_CXII:
  case CALC_NSPIRE_CXII_CAS:
  case CALC_NSPIRE_CXIIT:
  case CALC_NSPIRE_CXIIT_CAS:
    return tixx_byte2type(NSP_CONST, NSP_MAXTYPES, data);
  case CALC_NONE:
  case CALC_TI80:
  case CALC_TIPRESENTER:
  case CALC_MAX:
  default:
    tifiles_critical("%s: invalid model argument.", __FUNCTION__);
    return "";
  }
}

/**
 * tifiles_string2vartype:
 * @model: a calculator model.
 * @s: a type as string (like "REAL").
 *
 * Returns the type of variable.
 *
 * Return value: a type ID.
 **/
uint8_t TICALL tifiles_string2vartype(CalcModel model, const char *s)
{
  if (s == nullptr)
  {
    tifiles_critical("%s: invalid string !", __FUNCTION__);
    return 0;
  }

  if (accessory_owner_mask(model))
  {
    const AccessoryType *type = accessory_type_info(model, s);
    return type ? type->id : (uint8_t)-1;
  }

  switch (model) 
  {
#ifndef DISABLE_TI8X
  case CALC_TI73:
    return tixx_type2byte(TI73_CONST, TI73_MAXTYPES, s);
  case CALC_TI82:
    return tixx_type2byte(TI82_CONST, TI82_MAXTYPES, s);
  case CALC_TI83:
  case CALC_CBL:
  case CALC_CBR:
    return tixx_type2byte(TI83_CONST, TI83_MAXTYPES, s);
  case CALC_TI83P:
  case CALC_CBL2:
  case CALC_CBR2:
  case CALC_LABPRO:
    return ti83p_type2byte(s);
  case CALC_TI84P:
  case CALC_TI84P_USB:
    return ti84p_type2byte(s);
  case CALC_TI82A_USB:
    return ti82a_type2byte(s);
  case CALC_TI84PT_USB:
    return ti84pt_type2byte(s);
  case CALC_TI84PC:
  case CALC_TI84PC_USB:
    return ti84pc_type2byte(s);
  case CALC_TI83PCE_USB:
    return ti83pce_type2byte(s);
  case CALC_TI84PCE_USB:
    return ti84pce_type2byte(s);
  case CALC_TI82AEP_USB:
    return ti82aep_type2byte(s);
  case CALC_TI84EVO_USB:
  case CALC_TI83EVO_USB:
  case CALC_TI84EVOT_USB:
    return evo_type2byte(s);
  case CALC_TI85:
    return tixx_type2byte(TI85_CONST, TI85_MAXTYPES, s);
  case CALC_TI86:
    return tixx_type2byte(TI86_CONST, TI86_MAXTYPES, s);
#endif
#ifndef DISABLE_TI9X
  case CALC_TI89:
    return ti89_type2byte(s);
  case CALC_TI89T:
  case CALC_TI89T_USB:
    return ti89t_type2byte(s);
  case CALC_TI92:
    return ti92_type2byte(s);
  case CALC_TI92P:
    return ti92p_type2byte(s);
  case CALC_V200:
    return v200_type2byte(s);
#endif
  case CALC_NSPIRE:
  case CALC_NSPIRE_CRADLE:
  case CALC_NSPIRE_CLICKPAD:
  case CALC_NSPIRE_CLICKPAD_CAS:
  case CALC_NSPIRE_TOUCHPAD:
  case CALC_NSPIRE_TOUCHPAD_CAS:
  case CALC_NSPIRE_CX:
  case CALC_NSPIRE_CX_CAS:
  case CALC_NSPIRE_CMC:
  case CALC_NSPIRE_CMC_CAS:
  case CALC_NSPIRE_CXII:
  case CALC_NSPIRE_CXII_CAS:
  case CALC_NSPIRE_CXIIT:
  case CALC_NSPIRE_CXIIT_CAS:
    return tixx_type2byte(NSP_CONST, NSP_MAXTYPES, s);
  case CALC_NONE:
  case CALC_TI80:
  case CALC_TIPRESENTER:
  case CALC_MAX:
  default:
    tifiles_critical("%s: invalid model argument.", __FUNCTION__);
    return 0;
  }
}

/**
 * tifiles_vartype2fext:
 * @model: a calculator model.
 * @data: a type ID.
 *
 * Returns the file extension tipcially used to store this kind of variable(REAL, EQU, PRGM, ...).
 *
 * Return value: a string like "REAL".
 **/
const char *TICALL tifiles_vartype2fext(CalcModel model, uint8_t data)
{
  const uint8_t accessory = accessory_owner_mask(model);
  if (accessory)
  {
    if (data == 0x23 || (accessory == ACCESSORY_CBL2 && data == 0x29))
      return tifiles_fext_of_flash_os(model);
    return accessory == ACCESSORY_TIPRESENTER ? "he?" : "c2?";
  }
  switch (model) 
  {
#ifndef DISABLE_TI8X
  case CALC_TI73:
    return tixx_byte2fext(TI73_CONST, TI73_MAXTYPES, data, "73?");
  case CALC_TI82:
    return tixx_byte2fext(TI82_CONST, TI82_MAXTYPES, data, "82?");
  case CALC_TI83:
  case CALC_CBL:
  case CALC_CBR:
    return tixx_byte2fext(TI83_CONST, TI83_MAXTYPES, data, "83?");
  case CALC_TI83P:
  case CALC_CBL2:
  case CALC_CBR2:
  case CALC_LABPRO:
    return ti83p_byte2fext(data);
  case CALC_TI84P:
  case CALC_TI84P_USB:
    return ti84p_byte2fext(data);
  case CALC_TI82A_USB:
    return ti82a_byte2fext(data);
  case CALC_TI84PT_USB:
    return ti84pt_byte2fext(data);
  case CALC_TI84PC:
  case CALC_TI84PC_USB:
    return ti84pc_byte2fext(data);
  case CALC_TI83PCE_USB:
    return ti83pce_byte2fext(data);
  case CALC_TI84PCE_USB:
    return ti84pce_byte2fext(data);
  case CALC_TI82AEP_USB:
    return ti82aep_byte2fext(data);
  case CALC_TI84EVO_USB:
  case CALC_TI83EVO_USB:
  case CALC_TI84EVOT_USB:
    return evo_byte2fext(data);
  case CALC_TI85:
    return tixx_byte2fext(TI85_CONST, TI85_MAXTYPES, data, "85?");
  case CALC_TI86:
    return tixx_byte2fext(TI86_CONST, TI86_MAXTYPES, data, "86?");
#endif
#ifndef DISABLE_TI9X
  case CALC_TI89:
    return ti89_byte2fext(data);
  case CALC_TI89T:
  case CALC_TI89T_USB:
    return ti89t_byte2fext(data);
  case CALC_TI92:
    return ti92_byte2fext(data);
  case CALC_TI92P:
    return ti92p_byte2fext(data);
  case CALC_V200:
    return v200_byte2fext(data);
#endif
  case CALC_NSPIRE:
  case CALC_NSPIRE_CRADLE:
  case CALC_NSPIRE_CLICKPAD:
  case CALC_NSPIRE_CLICKPAD_CAS:
  case CALC_NSPIRE_TOUCHPAD:
  case CALC_NSPIRE_TOUCHPAD_CAS:
  case CALC_NSPIRE_CX:
  case CALC_NSPIRE_CX_CAS:
  case CALC_NSPIRE_CMC:
  case CALC_NSPIRE_CMC_CAS:
  case CALC_NSPIRE_CXII:
  case CALC_NSPIRE_CXII_CAS:
  case CALC_NSPIRE_CXIIT:
  case CALC_NSPIRE_CXIIT_CAS:
    return tixx_byte2fext(NSP_CONST, NSP_MAXTYPES, data, "tn?");
  case CALC_NONE:
  case CALC_TI80:
  case CALC_TIPRESENTER:
  case CALC_MAX:
  default:
    tifiles_critical("%s: invalid model argument.", __FUNCTION__);
    return "";
  }
}

/**
 * tifiles_fext2vartype:
 * @model: a calculator model.
 * @s: a file extension as string (like 89p).
 *
 * Returns the type ID of variable (REAL, EQU, PRGM, ...).
 *
 * Return value: a string like "PRGM".
 **/
uint8_t TICALL tifiles_fext2vartype(CalcModel model, const char *s)
{
  if (s == nullptr)
  {
    tifiles_critical("%s: invalid string !", __FUNCTION__);
    return 0;
  }


  const uint8_t accessory = accessory_owner_mask(model);
  if (accessory)
  {
    const char *alias = accessory == ACCESSORY_TIPRESENTER ? "hex" : "42u";
    return (!g_ascii_strcasecmp(s, tifiles_fext_of_flash_os(model))
         || !g_ascii_strcasecmp(s, alias)) ? 0x23 : (uint8_t)-1;
  }

  switch (model) 
  {
#ifndef DISABLE_TI8X
  case CALC_TI73:
    return tixx_fext2byte(TI73_CONST, TI73_MAXTYPES, s);
  case CALC_TI82:
    return tixx_fext2byte(TI82_CONST, TI82_MAXTYPES, s);
  case CALC_TI83:
  case CALC_CBL:
  case CALC_CBR:
    return tixx_fext2byte(TI83_CONST, TI83_MAXTYPES, s);
  case CALC_TI83P:
  case CALC_CBL2:
  case CALC_CBR2:
  case CALC_LABPRO:
    return ti83p_fext2byte(s);
  case CALC_TI84P:
  case CALC_TI84P_USB:
    return ti84p_fext2byte(s);
  case CALC_TI82A_USB:
    return ti82a_fext2byte(s);
  case CALC_TI84PT_USB:
    return ti84pt_fext2byte(s);
  case CALC_TI84PC:
  case CALC_TI84PC_USB:
    return ti84pc_fext2byte(s);
  case CALC_TI83PCE_USB:
    return ti83pce_fext2byte(s);
  case CALC_TI84PCE_USB:
    return ti84pce_fext2byte(s);
  case CALC_TI82AEP_USB:
    return ti82aep_fext2byte(s);
  case CALC_TI84EVO_USB:
  case CALC_TI83EVO_USB:
  case CALC_TI84EVOT_USB:
    return evo_fext2byte(s);
  case CALC_TI85:
    // Older TiLP releases wrote these suffixes.
    if (!g_ascii_strcasecmp(s, "85w")) return TI85_FUNC;
    if (!g_ascii_strcasecmp(s, "85y")) return TI85_EQU;
    if (!g_ascii_strcasecmp(s, "85z")) return TI85_ZRCL;
    return tixx_fext2byte(TI85_CONST, TI85_MAXTYPES, s);
  case CALC_TI86:
    // TI Graph Link and TI Connect for Mac use this equation suffix.
    if (!g_ascii_strcasecmp(s, "86e")) return TI86_EQU;
    return tixx_fext2byte(TI86_CONST, TI86_MAXTYPES, s);
#endif
#ifndef DISABLE_TI9X
  case CALC_TI89:
  case CALC_TI89T:
  case CALC_TI89T_USB:
    return !g_ascii_strcasecmp(s, "89n") ? TI89_EXPR : ti89_fext2byte(s);
  case CALC_TI92:
    return !g_ascii_strcasecmp(s, "92n") ? TI92_EXPR : ti92_fext2byte(s);
  case CALC_TI92P:
    return !g_ascii_strcasecmp(s, "9xn") ? TI92p_EXPR : ti92p_fext2byte(s);
  case CALC_V200:
    return !g_ascii_strcasecmp(s, "v2n") ? V200_EXPR : v200_fext2byte(s);
#endif
  case CALC_NSPIRE:
  case CALC_NSPIRE_CRADLE:
  case CALC_NSPIRE_CLICKPAD:
  case CALC_NSPIRE_CLICKPAD_CAS:
  case CALC_NSPIRE_TOUCHPAD:
  case CALC_NSPIRE_TOUCHPAD_CAS:
  case CALC_NSPIRE_CX:
  case CALC_NSPIRE_CX_CAS:
  case CALC_NSPIRE_CMC:
  case CALC_NSPIRE_CMC_CAS:
  case CALC_NSPIRE_CXII:
  case CALC_NSPIRE_CXII_CAS:
  case CALC_NSPIRE_CXIIT:
  case CALC_NSPIRE_CXIIT_CAS:
    return tixx_fext2byte(NSP_CONST, NSP_MAXTYPES, s);
  case CALC_NONE:
  case CALC_TI80:
  case CALC_TIPRESENTER:
  case CALC_MAX:
  default:
    tifiles_critical("%s: invalid model argument.", __FUNCTION__);
    return 0;
  }
}

/**
 * tifiles_vartype2type:
 * @model: a calculator model.
 * @id: a vartype ID.
 *
 * Returns the type ID of variable as string ("Real", "Program", ...).
 * The function is localized.
 *
 * Return value: a string like "Assembly Program".
 **/
const char *TICALL tifiles_vartype2type(CalcModel model, uint8_t vartype)
{
  if (accessory_owner_mask(model))
  {
    const AccessoryType *type = accessory_type_info(model, vartype);
    return type ? type->desc : _("Unknown");
  }
  switch (model)
  {
#ifndef DISABLE_TI8X
  case CALC_TI73:
    return tixx_byte2desc(TI73_CONST, TI73_MAXTYPES, vartype);
  case CALC_TI82:
    return tixx_byte2desc(TI82_CONST, TI82_MAXTYPES, vartype);
  case CALC_TI83:
  case CALC_CBL:
  case CALC_CBR:
    return tixx_byte2desc(TI83_CONST, TI83_MAXTYPES, vartype);
  case CALC_TI83P:
  case CALC_CBL2:
  case CALC_CBR2:
  case CALC_LABPRO:
    return ti83p_byte2desc(vartype);
  case CALC_TI84P:
  case CALC_TI84P_USB:
    return ti84p_byte2desc(vartype);
  case CALC_TI82A_USB:
    return ti82a_byte2desc(vartype);
  case CALC_TI84PT_USB:
    return ti84pt_byte2desc(vartype);
  case CALC_TI84PC:
  case CALC_TI84PC_USB:
    return ti84pc_byte2desc(vartype);
  case CALC_TI83PCE_USB:
    return ti83pce_byte2desc(vartype);
  case CALC_TI84PCE_USB:
    return ti84pce_byte2desc(vartype);
  case CALC_TI82AEP_USB:
    return ti82aep_byte2desc(vartype);
  case CALC_TI84EVO_USB:
  case CALC_TI83EVO_USB:
  case CALC_TI84EVOT_USB:
    return evo_byte2desc(vartype);
  case CALC_TI85:
    return tixx_byte2desc(TI85_CONST, TI85_MAXTYPES, vartype);
  case CALC_TI86:
    return tixx_byte2desc(TI86_CONST, TI86_MAXTYPES, vartype);
#endif
#ifndef DISABLE_TI9X
  case CALC_TI89:
    return ti89_byte2desc(vartype);
  case CALC_TI89T:
  case CALC_TI89T_USB:
    return ti89t_byte2desc(vartype);
  case CALC_TI92:
    return ti92_byte2desc(vartype);
  case CALC_TI92P:
    return ti92p_byte2desc(vartype);
  case CALC_V200:
    return v200_byte2desc(vartype);
#endif
  case CALC_NSPIRE:
  case CALC_NSPIRE_CRADLE:
  case CALC_NSPIRE_CLICKPAD:
  case CALC_NSPIRE_CLICKPAD_CAS:
  case CALC_NSPIRE_TOUCHPAD:
  case CALC_NSPIRE_TOUCHPAD_CAS:
  case CALC_NSPIRE_CX:
  case CALC_NSPIRE_CX_CAS:
  case CALC_NSPIRE_CMC:
  case CALC_NSPIRE_CMC_CAS:
  case CALC_NSPIRE_CXII:
  case CALC_NSPIRE_CXII_CAS:
  case CALC_NSPIRE_CXIIT:
  case CALC_NSPIRE_CXIIT_CAS:
    return tixx_byte2desc(NSP_CONST, NSP_MAXTYPES, vartype);
  case CALC_NONE:
  case CALC_TI80:
  case CALC_TIPRESENTER:
  case CALC_MAX:
  default:
    tifiles_critical("%s: invalid model argument.", __FUNCTION__);
    return "";
  }
}

/**
 * tifiles_vartype2icon:
 * @model: a calculator model.
 * @id: a vartype ID.
 *
 * Returns the type ID of variable as string ("Real", "Program", ...).
 * Same as #tifiles_vartype2type but un-localized.
 *
 * Return value: a string like "Assembly Program".
 **/
const char *TICALL tifiles_vartype2icon(CalcModel model, uint8_t vartype)
{
  if (accessory_owner_mask(model))
  {
    const AccessoryType *type = accessory_type_info(model, vartype);
    return type ? type->desc : "Unknown";
  }
  switch (model) 
  {
#ifndef DISABLE_TI8X
  case CALC_TI73:
    return tixx_byte2icon(TI73_CONST, TI73_MAXTYPES, vartype);
  case CALC_TI82:
    return tixx_byte2icon(TI82_CONST, TI82_MAXTYPES, vartype);
  case CALC_TI83:
  case CALC_CBL:
  case CALC_CBR:
    return tixx_byte2icon(TI83_CONST, TI83_MAXTYPES, vartype);
  case CALC_TI83P:
  case CALC_CBL2:
  case CALC_CBR2:
  case CALC_LABPRO:
    return ti83p_byte2icon(vartype);
  case CALC_TI84P:
  case CALC_TI84P_USB:
    return ti84p_byte2icon(vartype);
  case CALC_TI82A_USB:
    return ti82a_byte2icon(vartype);
  case CALC_TI84PT_USB:
    return ti84pt_byte2icon(vartype);
  case CALC_TI84PC:
  case CALC_TI84PC_USB:
    return ti84pc_byte2icon(vartype);
  case CALC_TI83PCE_USB:
    return ti83pce_byte2icon(vartype);
  case CALC_TI84PCE_USB:
    return ti84pce_byte2icon(vartype);
  case CALC_TI82AEP_USB:
    return ti82aep_byte2icon(vartype);
  case CALC_TI84EVO_USB:
  case CALC_TI83EVO_USB:
  case CALC_TI84EVOT_USB:
    return evo_byte2icon(vartype);
  case CALC_TI85:
    return tixx_byte2icon(TI85_CONST, TI85_MAXTYPES, vartype);
  case CALC_TI86:
    return tixx_byte2icon(TI86_CONST, TI86_MAXTYPES, vartype);
#endif
#ifndef DISABLE_TI9X
  case CALC_TI89:
    return ti89_byte2icon(vartype);
  case CALC_TI89T:
  case CALC_TI89T_USB:
    return ti89t_byte2icon(vartype);
  case CALC_TI92:
    return ti92_byte2icon(vartype);
  case CALC_TI92P:
    return ti92p_byte2icon(vartype);
  case CALC_V200:
    return v200_byte2icon(vartype);
#endif
  case CALC_NSPIRE:
  case CALC_NSPIRE_CRADLE:
  case CALC_NSPIRE_CLICKPAD:
  case CALC_NSPIRE_CLICKPAD_CAS:
  case CALC_NSPIRE_TOUCHPAD:
  case CALC_NSPIRE_TOUCHPAD_CAS:
  case CALC_NSPIRE_CX:
  case CALC_NSPIRE_CX_CAS:
  case CALC_NSPIRE_CMC:
  case CALC_NSPIRE_CMC_CAS:
  case CALC_NSPIRE_CXII:
  case CALC_NSPIRE_CXII_CAS:
  case CALC_NSPIRE_CXIIT:
  case CALC_NSPIRE_CXIIT_CAS:
    return tixx_byte2icon(NSP_CONST, NSP_MAXTYPES, vartype);
  case CALC_NONE:
  case CALC_TI80:
  case CALC_TIPRESENTER:
  case CALC_MAX:
  default:
    tifiles_critical("%s: invalid model argument.", __FUNCTION__);
    return "";
  }
}

/****************/
/* Global types */
/****************/

/**
 * tifiles_folder_type
 * @model: a calculator model in #CalcModel enumeration.
 *
 * Returns the variable type ID used for encoding folders.
 *
 * Return value: a type ID.
 **/
uint8_t TICALL tifiles_folder_type(CalcModel model)
{
  // Type 1Fh is a full-directory transfer record, not a navigable folder.
  if (accessory_owner_mask(model)) return (uint8_t)-1;
  switch (model) 
  {
#ifndef DISABLE_TI8X
  case CALC_TI73:
    return TI73_DIR;
  case CALC_TI80:
    return -1;
  case CALC_TI82:
    return -1;
  case CALC_TI83:
  case CALC_CBL:
  case CALC_CBR:
    return TI83_DIR;
  case CALC_TI83P:
  case CALC_TI84P:
  case CALC_TI84PC:
  case CALC_TI84P_USB:
  case CALC_TI84PC_USB:
  case CALC_TI83PCE_USB:
  case CALC_TI84PCE_USB:
  case CALC_TI82A_USB:
  case CALC_TI84PT_USB:
  case CALC_TI82AEP_USB:
  case CALC_CBL2: // Dubious
  case CALC_CBR2: // Dubious
  case CALC_LABPRO: // Dubious
    return TI83p_DIR;
  case CALC_TI84EVO_USB:
  case CALC_TI83EVO_USB:
  case CALC_TI84EVOT_USB:
    return -1;
  case CALC_TI85:
    return -1;
  case CALC_TI86:
    return TI86_DIR;
#endif
#ifndef DISABLE_TI9X
  case CALC_TI89:
  case CALC_TI89T:
  case CALC_TI89T_USB:
    return TI89_DIR;
  case CALC_TI92:
    return TI92_DIR;
  case CALC_TI92P:
    return TI92p_DIR;
  case CALC_V200:
    return V200_DIR;
#endif
  case CALC_NSPIRE:
  case CALC_NSPIRE_CRADLE:
  case CALC_NSPIRE_CLICKPAD:
  case CALC_NSPIRE_CLICKPAD_CAS:
  case CALC_NSPIRE_TOUCHPAD:
  case CALC_NSPIRE_TOUCHPAD_CAS:
  case CALC_NSPIRE_CX:
  case CALC_NSPIRE_CX_CAS:
  case CALC_NSPIRE_CMC:
  case CALC_NSPIRE_CMC_CAS:
  case CALC_NSPIRE_CXII:
  case CALC_NSPIRE_CXII_CAS:
  case CALC_NSPIRE_CXIIT:
  case CALC_NSPIRE_CXIIT_CAS:
    return NSP_DIR;
  case CALC_NONE:
  case CALC_TIPRESENTER:
  case CALC_MAX:
  default:
    tifiles_critical("%s: invalid model argument.", __FUNCTION__);
    break;
  }

  return -1;
}

/**
 * tifiles_flash_type
 * @model: a calculator model in #CalcModel enumeration.
 *
 * Returns the variable type ID used for encoding FLASH apps.
 *
 * Return value: a type ID.
 **/
uint8_t TICALL tifiles_flash_type(CalcModel model)
{
  const uint8_t accessory = accessory_owner_mask(model);
  if (accessory) return accessory == ACCESSORY_CBL2 ? 0x29 : (uint8_t)-1;
  switch (model) 
  {
#ifndef DISABLE_TI8X
  case CALC_TI73:
    return TI73_APPL;
  case CALC_TI80:
    return -1;
  case CALC_TI82:
    return -1;
  case CALC_TI83:
  case CALC_CBL:
  case CALC_CBR:
  case CALC_CBL2:
  case CALC_CBR2:
  case CALC_LABPRO:
    return -1;
  case CALC_TI83P:
  case CALC_TI84P:
  case CALC_TI84PC:
  case CALC_TI84P_USB:
  case CALC_TI84PC_USB:
  case CALC_TI83PCE_USB:
  case CALC_TI84PCE_USB:
    return TI83p_APPL;
  case CALC_TI82A_USB:
  case CALC_TI84PT_USB:
  case CALC_TI82AEP_USB:
  case CALC_TI84EVO_USB:
  case CALC_TI83EVO_USB:
  case CALC_TI84EVOT_USB:
    return -1;
  case CALC_TI85:
    return -1;
  case CALC_TI86:
    return -1;
#endif
#ifndef DISABLE_TI9X
  case CALC_TI89:
  case CALC_TI89T:
  case CALC_TI89T_USB:
    return TI89_APPL;
  case CALC_TI92:
    return -1;
  case CALC_TI92P:
    return TI92p_APPL;
  case CALC_V200:
    return V200_APPL;
#endif
  case CALC_NSPIRE:
  case CALC_NSPIRE_CRADLE:
  case CALC_NSPIRE_CLICKPAD:
  case CALC_NSPIRE_CLICKPAD_CAS:
  case CALC_NSPIRE_TOUCHPAD:
  case CALC_NSPIRE_TOUCHPAD_CAS:
  case CALC_NSPIRE_CX:
  case CALC_NSPIRE_CX_CAS:
  case CALC_NSPIRE_CMC:
  case CALC_NSPIRE_CMC_CAS:
  case CALC_NSPIRE_CXII:
  case CALC_NSPIRE_CXII_CAS:
  case CALC_NSPIRE_CXIIT:
  case CALC_NSPIRE_CXIIT_CAS:
  case CALC_NONE:
  case CALC_TIPRESENTER:
  case CALC_MAX:
  default:
    tifiles_critical("%s: invalid model argument.", __FUNCTION__);
    break;
  }

  return -1;
}

/**
 * tifiles_idlist_type
 * @model: a calculator model in #CalcModel enumeration.
 *
 * Returns the variable type ID used for encoding IDLIST variable.
 *
 * Return value: a type ID.
 **/
uint8_t TICALL tifiles_idlist_type(CalcModel model)
{
  switch (model) 
  {
#ifndef DISABLE_TI8X
  case CALC_TI73:
    return TI73_IDLIST;
  case CALC_TI80:
    return -1;
  case CALC_TI82:
    return -1;
  case CALC_TI83:
  case CALC_CBL:
  case CALC_CBR:
  case CALC_CBL2:
  case CALC_CBR2:
  case CALC_LABPRO:
    return -1;
  case CALC_TI83P:
  case CALC_TI84P:
  case CALC_TI84PC:
  case CALC_TI84P_USB:
  case CALC_TI84PC_USB:
  case CALC_TI83PCE_USB:
  case CALC_TI84PCE_USB:
  case CALC_TI82A_USB:
  case CALC_TI84PT_USB:
  case CALC_TI82AEP_USB:
    return TI83p_IDLIST;
  case CALC_TI84EVO_USB:
  case CALC_TI83EVO_USB:
  case CALC_TI84EVOT_USB:
    return -1;
  case CALC_TI85:
    return -1;
  case CALC_TI86:
    return -1;
#endif
#ifndef DISABLE_TI9X
  case CALC_TI89:
  case CALC_TI89T:
  case CALC_TI89T_USB:
    return TI89_IDLIST;
  case CALC_TI92:
    return -1;
  case CALC_TI92P:
    return TI92p_IDLIST;
  case CALC_V200:
    return V200_IDLIST;
#endif
  case CALC_NSPIRE:
  case CALC_NSPIRE_CRADLE:
  case CALC_NSPIRE_CLICKPAD:
  case CALC_NSPIRE_CLICKPAD_CAS:
  case CALC_NSPIRE_TOUCHPAD:
  case CALC_NSPIRE_TOUCHPAD_CAS:
  case CALC_NSPIRE_CX:
  case CALC_NSPIRE_CX_CAS:
  case CALC_NSPIRE_CMC:
  case CALC_NSPIRE_CMC_CAS:
  case CALC_NSPIRE_CXII:
  case CALC_NSPIRE_CXII_CAS:
  case CALC_NSPIRE_CXIIT:
  case CALC_NSPIRE_CXIIT_CAS:
  case CALC_TIPRESENTER:
    return -1;
  case CALC_NONE:
  case CALC_MAX:
  default:
    tifiles_critical("%s: invalid model argument.", __FUNCTION__);
    break;
  }

  return -1;
}

/*****************/
/* Miscellaneous */
/*****************/

/**
 * tifiles_calctype2signature:
 * @model: a calculator model.
 *
 * Returns the signature used at the top of a TI file depending on the
 * calculator model.
 *
 * Return value: a string like "**TI89**".
 **/
const char *TICALL tifiles_calctype2signature(CalcModel model)
{
  switch (model) 
  {
  case CALC_NONE:
    return "**TI??**";
#ifndef DISABLE_TI8X
  case CALC_TI73:
    return "**TI73**";
  case CALC_TI82:
    return "**TI82**";
  case CALC_TI83:
  case CALC_CBL: // Dubious
  case CALC_CBR: // Dubious
    return "**TI83**";
  case CALC_TI83P:
  case CALC_TI84P:
  case CALC_TI84PC:
  case CALC_TI84P_USB:
  case CALC_TI84PC_USB:
  case CALC_TI83PCE_USB:
  case CALC_TI84PCE_USB:
  case CALC_TI82A_USB:
  case CALC_TI84PT_USB:
  case CALC_TI82AEP_USB:
  case CALC_CBL2: // Dubious
  case CALC_CBR2: // Dubious
  case CALC_LABPRO: // Dubious
    return "**TI83F*";
  case CALC_TI84EVO_USB:
  case CALC_TI83EVO_USB:
  case CALC_TI84EVOT_USB:
    return "";
  case CALC_TI85:
    return "**TI85**";
  case CALC_TI86:
    return "**TI86**";
#endif
#ifndef DISABLE_TI9X
  case CALC_TI89:
    return "**TI89**";
  case CALC_TI89T:
  case CALC_TI89T_USB:
    return "**TI89**";
  case CALC_TI92:
    return "**TI92**";
  case CALC_TI92P:
  case CALC_V200:
    return "**TI92P*";
#endif
  case CALC_TI80:
  case CALC_NSPIRE:
  case CALC_NSPIRE_CRADLE:
  case CALC_NSPIRE_CLICKPAD:
  case CALC_NSPIRE_CLICKPAD_CAS:
  case CALC_NSPIRE_TOUCHPAD:
  case CALC_NSPIRE_TOUCHPAD_CAS:
  case CALC_NSPIRE_CX:
  case CALC_NSPIRE_CX_CAS:
  case CALC_NSPIRE_CMC:
  case CALC_NSPIRE_CMC_CAS:
  case CALC_NSPIRE_CXII:
  case CALC_NSPIRE_CXII_CAS:
  case CALC_NSPIRE_CXIIT:
  case CALC_NSPIRE_CXIIT_CAS:
  case CALC_TIPRESENTER:
    return "";
  case CALC_MAX:
  default:
    tifiles_critical("%s: invalid model argument.", __FUNCTION__);
    break;
  }

  return nullptr;
}

/**
 * tifiles_signature2calctype:
 * @s: a TI file signature like "**TI89**".
 *
 * Returns the calculator model contained in the signature.
 *
 * Return value: a calculator model.
 **/
CalcModel TICALL tifiles_signature2calctype(const char *s)
{
  if (s != nullptr)
  {
    if (!g_ascii_strcasecmp(s, "**TI73**"))
      return CALC_TI73;
    else if (!g_ascii_strcasecmp(s, "**TI82**"))
      return CALC_TI82;
    else if (!g_ascii_strcasecmp(s, "**TI83**"))
      return CALC_TI83;
    else if (!g_ascii_strcasecmp(s, "**TI83F*"))
      return CALC_TI83P;
    else if (!g_ascii_strcasecmp(s, "**TI85**"))
      return CALC_TI85;
    else if (!g_ascii_strcasecmp(s, "**TI86**"))
      return CALC_TI86;
    else if (!g_ascii_strcasecmp(s, "**TI89**"))
      return CALC_TI89;
    else if (!g_ascii_strcasecmp(s, "**TI92**"))
      return CALC_TI92;
    else if (!g_ascii_strcasecmp(s, "**TI92P*"))
      return CALC_TI92P;
    else if (!g_ascii_strcasecmp(s, "**V200**"))
      return CALC_V200;
    else if (!g_ascii_strcasecmp(s, "**TICBL*"))
      return CALC_CBL2;
  }
  tifiles_critical("%s: invalid signature.", __FUNCTION__);
  return CALC_NONE;
}
