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

/*
	TI File Format handling routines
	Calcs: 73/82/83/83+/84+/85/86
*/

/*
	Thanks to Adrian Mettler <amettler@hmc.edu> for his patch which fixes
	some TI85/86 file issues (padded, not padded).
*/

#include <glib/gstdio.h>
#include <stdlib.h>
#include <string.h>

#include <ticonv.h>
#include "tifiles.h"
#include "error.h"
#include "logging.h"
#include "typesxx.h"
#include "files8x.h"
#include "flash_format.h"
#include "rwfile.h"
#include "intelhex.h"

#ifndef DISABLE_TI8X

/********/
/* Misc */
/********/

static const uint8_t fsignature85[3] = { 0x1A, 0x0C, 0x00 };	//TI85
static const uint8_t fsignature8x[3] = { 0x1A, 0x0A, 0x00 };	//TI73, 82, 83, 86


static int is_ti8586(CalcModel model)
{
	return ((model == CALC_TI85) || (model == CALC_TI86));
}

static int is_ti83p(CalcModel model)
{
	return ((model == CALC_TI83P) || (model == CALC_TI84P) || (model == CALC_TI84P_USB)
	        || (model == CALC_TI84PC) || (model == CALC_TI84PC_USB)
	        || (model == CALC_TI83PCE_USB) || (model == CALC_TI84PCE_USB) || (model == CALC_TI82A_USB) || (model == CALC_TI84PT_USB) || (model == CALC_TI82AEP_USB));
}

static uint16_t compute_backup_sum(BackupContent* content, uint16_t header_size)
{
	uint16_t sum = 0;

	sum += header_size;
	sum += tifiles_checksum((uint8_t *)&(content->data_length1), 2U);
	sum += content->type;
	if (header_size >= 12)
	{
		sum += content->version;
	}
	sum += tifiles_checksum((uint8_t *)&(content->data_length2), 2U);
	sum += tifiles_checksum((uint8_t *)&(content->data_length3), 2U);
	if (content->model != CALC_TI86)
	{
		sum += tifiles_checksum((uint8_t *)&(content->mem_address), 2U);
	}
	else
	{
		sum += tifiles_checksum((uint8_t *)&(content->data_length4), 2U);
	}

	sum += tifiles_checksum((uint8_t *)&(content->data_length1), 2U);
	sum += tifiles_checksum(content->data_part1, content->data_length1);
	sum += tifiles_checksum((uint8_t *)&(content->data_length2), 2U);
	sum += tifiles_checksum(content->data_part2, content->data_length2);
	sum += tifiles_checksum((uint8_t *)&(content->data_length3), 2U);
	sum += tifiles_checksum(content->data_part3, content->data_length3);
	sum += tifiles_checksum((uint8_t *)&(content->data_length4), 2U);
	sum += tifiles_checksum(content->data_part4, content->data_length4);

	return sum;
}

/***********/
/* Reading */
/***********/

/**
 * ti8x_file_read_regular:
 * @filename: name of single/group file to open.
 * @content: where to store the file content.
 *
 * Load the single/group file into a Ti8xRegular structure.
 *
 * Structure content must be freed with #tifiles_content_delete_regular when
 * no longer used. If error occurs, the structure content is released for you.
 *
 * Return value: an error code, 0 otherwise.
 **/
int ti8x_file_read_regular(const char *filename, Ti8xRegular *content)
{
	FILE *f;
	uint16_t tmp = 0x000B;
	long offset = 0;
	unsigned int i;
	int ti83p_flag = 0;
	uint8_t name_length = 8;	// ti85/86 only
	uint16_t data_size, sum = 0;
	long cur_pos;
	uint32_t file_size;
	char signature[9];
	char varname[VARNAME_MAX];
	int ret = ERR_FILE_IO;

	if (content == nullptr)
	{
		tifiles_critical("%s: an argument is NULL", __FUNCTION__);
		return ERR_INVALID_FILE;
	}

	if (!tifiles_file_is_regular(filename))
	{
		ret = ERR_INVALID_FILE;
		goto tfrr2;
	}

	f = g_fopen(filename, "rb");
	if (f == nullptr) 
	{
		tifiles_warning("Unable to open this file: %s", filename);
		ret = ERR_FILE_OPEN;
		goto tfrr2;
	}

	// Get file size, then rewind.
	if (fseek(f, 0, SEEK_END) < 0) goto tfrr;
	cur_pos = ftell(f);
	if (cur_pos < 0) goto tfrr;
	if (fseek(f, 0, SEEK_SET) < 0) goto tfrr;

	// The TI-Z80 and TI-eZ80 series' members have at best 4 MB of Flash (TODO: modify this code if this no longer holds).
	// Regular / group files larger than that size are highly dubious, files larger than twice that size are insane.
	if (cur_pos >= (8L << 20))
	{
		ret = ERR_INVALID_FILE;
		goto tfrr;
	}
	file_size = (uint32_t)cur_pos;

	if (fread_8_chars(f, signature) < 0) goto tfrr; // Offset 0
	content->model = tifiles_signature2calctype(signature);
	if (content->model == CALC_NONE)
	{
		ret = ERR_INVALID_FILE;
		goto tfrr;
	}
	if (content->model_dst == CALC_NONE)
	{
		content->model_dst = content->model;
	}
	if (fskip(f, 3) < 0) goto tfrr; // Offset 0x8
	if (fread_n_chars(f, 42, content->comment) < 0) goto tfrr; // Offset 0xB
	if (fread_word(f, &data_size) < 0) goto tfrr; // Offset 0x35
	if ((uint32_t)data_size > file_size)
	{
		ret = ERR_INVALID_FILE;
		goto tfrr;
	}

	// search for the number of entries by parsing the whole file
	offset = ftell(f); // Offset 0x37
	if (offset == -1L) goto tfrr;

	for (i = 0;; i++) 
	{
		const long current_offset = ftell(f);
		/* We are done finding entries once we reach the end of the data segment
		 * as defined in the header.  This works better than magic numbers, as
		 * as there exist files in the wild with incorrect magic numbers that
		 * transmit correctly with TI's software and with this code.
		 *   Adrian Mettler
		 */
		if (current_offset == -1L) goto tfrr;
		if (current_offset >= offset + data_size)
		{
			break;
		}

		if (fread_word(f, &tmp) < 0) goto tfrr; // Offset N, 0x37 for the first entry
		if (tmp == 0x0D)
		{
			ti83p_flag = !0;		// true TI83+ file (2 extra bytes)
		}

		if (content->model == CALC_TI85)
		{
			// length &  name with no padding
			if (fskip(f, 3) < 0) goto tfrr; // Offset N+2, 0x39 for the first entry
			if (fread_byte(f, &name_length) < 0) goto tfrr; // Offset N+5, 0x3C for the first entry
			if (name_length > 8)
			{
				ret = ERR_INVALID_FILE;
				goto tfrr;
			}
			if (fskip(f, name_length) < 0) goto tfrr; // Offset N+6+name_length, 0x3D for the first entry
		}
		else if (content->model == CALC_TI86)
		{
			/* name may follow one of four conventions: padded with SPC bytes
			 * (most correct, generated by TI's software), padded with NULL bytes,
			 * unpadded (like TI85) or partially padded (garbaged).  
			 * TI's software accepts all four, so we should too.
			 */
			const bool padded86 = tmp >= 0x0C;	// Shorter headers use TI-85 style names.

			if (fskip(f, 3) < 0) goto tfrr; // Offset N+2, 0x39 for the first entry
			if (fread_byte(f, &name_length) < 0) goto tfrr; // Offset N+5, 0x3C for the first entry
			if (name_length > 8)
			{
				ret = ERR_INVALID_FILE;
				goto tfrr;
			}
			if (fskip(f, name_length) < 0) goto tfrr; // Offset N+6+name_length, 0x3D for the first entry

			if (padded86)
			{
				if (fskip(f, 8 - name_length) < 0) goto tfrr;
			}
		}
		else if (ti83p_flag)
		{
			if (fskip(f, 13) < 0) goto tfrr; // Offset N+2, 0x39 for the first entry.
		}
		else
		{
			if (fskip(f, 11) < 0) goto tfrr; // Offset N+2, 0x39 for the first entry.
		}
		if (fread_word(f, &tmp) < 0) goto tfrr; // Offset depends on model.
		if (fskip(f, tmp) < 0) goto tfrr;
	}

	if (fseek(f, offset, SEEK_SET) < 0) goto tfrr; // Offset 0x37

	content->num_entries = i;
	content->entries = (VarEntry **)g_malloc0((content->num_entries + 1) * sizeof(VarEntry*));
	if (content->entries == nullptr) 
	{
		ret = ERR_MALLOC;
		goto tfrr;
	}

	for (i = 0; i < content->num_entries; i++) 
	{
		VarEntry *entry = content->entries[i] = (VarEntry *)g_malloc0(sizeof(VarEntry));
		uint16_t packet_length, entry_size;

		if (fread_word(f, &packet_length) < 0) goto tfrr; // Offset 0x37
		if ((uint32_t)packet_length > file_size)
		{
			ret = ERR_INVALID_FILE;
			goto tfrr;
		}
		if (fread_word(f, &entry_size) < 0) goto tfrr; // Offset 0x39
		if ((uint32_t)entry_size > file_size)
		{
			ret = ERR_INVALID_FILE;
			goto tfrr;
		}
		entry->size = entry_size;
		if (fread_byte(f, &(entry->type)) < 0) goto tfrr; // Offset 0x3B
		if (is_ti8586(content->model))
		{
			if (fread_byte(f, &name_length) < 0) goto tfrr; // Offset 0x3C
		}
		if (fread_n_chars(f, name_length, varname) < 0) goto tfrr; // Offset up to 0x44
		ticonv_varname_from_tifile_sn(content->model_dst, varname, entry->name, sizeof(entry->name), entry->type);
		// TI-86 groups can mix padded and unpadded names.
		if (content->model == CALC_TI86 && packet_length >= 0x0C)
		{
			for (unsigned int j = 0; j < 8U - name_length; j++)
			{
				sum += (uint8_t)fgetc(f);
			}
		}
		if (ti83p_flag) 
		{
			uint16_t attribute;
			if (fread_word(f, &attribute) < 0) goto tfrr; // Offset 0x44
			// Handle both the files created by TI-Connect and the files created by
			// some broken versions of libtifiles.
			if (attribute == 0x80)
			{
				entry->attr = ATTRB_ARCHIVED;
				entry->version = 0;
			}
			else
			{
				entry->attr = ((attribute & 0x8000) ? ATTRB_ARCHIVED : ATTRB_NONE);
				entry->version = (uint8_t)(attribute & 0xff);
			}

			// Handle broken 84+CSE Pic files created by older versions of libtifiles.
			if (entry->type == TI84p_PIC && entry->size == 0x55bb && entry->version == 0)
			{
				entry->version = 10;
			}

			sum += MSB(attribute);
			sum += LSB(attribute);
		}
		if (fread_word(f, nullptr) < 0) goto tfrr;

		entry->data = (uint8_t *) g_malloc0(entry->size ? entry->size : 1);
		if (entry->data == nullptr) 
		{
			ret = ERR_MALLOC;
			goto tfrr;
		}

		if (fread(entry->data, 1, entry->size, f) < entry->size) goto tfrr;

		sum += packet_length;
		sum += tifiles_checksum((uint8_t *)&(entry->size), 2U);
		sum += entry->type;
		if (is_ti8586(content->model))
		{
			sum += (uint16_t)strlen(entry->name);
		}
		sum += tifiles_checksum((uint8_t *)varname, name_length);
		sum += 0; // see above (file may be padded with garbage)
		sum += tifiles_checksum((uint8_t *)&(entry->size), 2U);
		sum += tifiles_checksum(entry->data, entry->size);
	}

	if (fread_word(f, &(content->stored_checksum)) < 0) goto tfrr;
	if (sum != content->stored_checksum)
	{
		tifiles_warning("Checksum mismatch in %s: computed: %0x04X / stored: %0x04X", filename, sum, content->stored_checksum);
	}
	content->checksum = sum;	// sum of all checksums but unused

	fclose(f);
	return 0;

tfrr:	// release on exit
	tifiles_critical("%s: error reading / understanding file %s", __FUNCTION__, filename);
	fclose(f);
tfrr2:
	tifiles_content_delete_regular(content);
	return ret;
}

/**
 * ti8x_file_read_backup:
 * @filename: name of backup file to open.
 * @content: where to store the file content.
 *
 * Load the backup file into a Ti8xBackup structure.
 *
 * Structure content must be freed with #tifiles_content_delete_backup when
 * no longer used. If error occurs, the structure content is released for you.
 *
 * Return value: an error code, 0 otherwise.
 **/
int ti8x_file_read_backup(const char *filename, Ti8xBackup *content)
{
	FILE *f;
	long cur_pos = 0;
	char signature[9];
	uint16_t sum;
	uint16_t file_size, header_size;
	uint8_t extra_header[3] = { 0, 0, 0 };
	int ret = ERR_FILE_IO;

	if (content == nullptr)
	{
		tifiles_critical("%s: an argument is NULL", __FUNCTION__);
		return ERR_INVALID_FILE;
	}

	if (!tifiles_file_is_backup(filename) && !tifiles_file_has_ti_header(filename))
	{
		ret = ERR_INVALID_FILE;
		goto tfrb2;
	}

	f = g_fopen(filename, "rb");
	if (f == nullptr) 
	{
		tifiles_info( "Unable to open this file: %s", filename);
		ret = ERR_FILE_OPEN;
		goto tfrb2;
	}

	// Get file size, then rewind.
	if (fseek(f, 0, SEEK_END) < 0) goto tfrb;
	cur_pos = ftell(f);
	if (cur_pos < 0) goto tfrb;
	if (fseek(f, 0, SEEK_SET) < 0) goto tfrb;

	// The TI-Z80 backup format cannot handle more than 65535 bytes.
	if (cur_pos >= 65536L)
	{
		ret = ERR_INVALID_FILE;
		goto tfrb;
	}
	file_size = (uint16_t)cur_pos;

	if (fread_8_chars(f, signature) < 0) goto tfrb;
	content->model = tifiles_signature2calctype(signature);
	if (content->model == CALC_NONE)
	{
		ret = ERR_INVALID_FILE;
		goto tfrb;
	}
	if (fskip(f, 3) < 0) goto tfrb;
	if (fread_n_chars(f, 42, content->comment) < 0) goto tfrb;
	if (fread_word(f, nullptr) < 0) goto tfrb;

	if (fread_word(f, &header_size) < 0) goto tfrb;
	if (header_size < 9 || header_size > 12)
	{
		ret = ERR_INVALID_FILE;
		goto tfrb;
	}

	if (fread_word(f, &(content->data_length1)) < 0) goto tfrb;
	if (content->data_length1 > file_size)
	{
		ret = ERR_INVALID_FILE;
		goto tfrb;
	}
	if (fread_byte(f, &(content->type)) < 0) goto tfrb;
	if (fread_word(f, &(content->data_length2)) < 0) goto tfrb;
	if (content->data_length2 > file_size)
	{
		ret = ERR_INVALID_FILE;
		goto tfrb;
	}
	if (fread_word(f, &(content->data_length3)) < 0) goto tfrb;
	if (content->data_length3 > file_size)
	{
		ret = ERR_INVALID_FILE;
		goto tfrb;
	}
	content->data_length4 = 0;
	if (content->model != CALC_TI86)
	{
		if (fread_word(f, &(content->mem_address)) < 0) goto tfrb;
	}
	else
	{
		if (fread_word(f, &(content->data_length4)) < 0) goto tfrb;
	}
	if (content->data_length4 > file_size)
	{
		ret = ERR_INVALID_FILE;
		goto tfrb;
	}
	if (header_size > 9)
	{
		if (fread(extra_header, 1, header_size - 9, f) < (size_t)header_size - 9) goto tfrb;
	}
	content->version = extra_header[2];

	if (fread_word(f, nullptr) < 0) goto tfrb;
	content->data_part1 = (uint8_t *)g_malloc0(content->data_length1);
	if (content->data_part1 == nullptr) 
	{
		ret = ERR_MALLOC;
		goto tfrb;
	}
	if (fread(content->data_part1, 1, content->data_length1, f) < content->data_length1) goto tfrb;

	if (fread_word(f, nullptr) < 0) goto tfrb;
	content->data_part2 = (uint8_t *)g_malloc0(content->data_length2);
	if (content->data_part2 == nullptr) 
	{
		ret = ERR_MALLOC;
		goto tfrb;
	}
	if (fread(content->data_part2, 1, content->data_length2, f) < content->data_length2) goto tfrb;

	if (content->data_length3)	// can be 0000 on TI86
	{
		if (fread_word(f, nullptr) < 0) goto tfrb;
		content->data_part3 = (uint8_t *)g_malloc0(content->data_length3);
		if (content->data_part3 == nullptr) 
		{
			ret = ERR_MALLOC;
			goto tfrb;
		}
		if (fread(content->data_part3, 1, content->data_length3, f) < content->data_length3) goto tfrb;
	}

	if (content->model == CALC_TI86) 
	{
		if (fread_word(f, nullptr) < 0) goto tfrb;
		content->data_part4 = (uint8_t *)g_malloc0(content->data_length4);
		if (content->data_part4 == nullptr) 
		{
			ret = ERR_MALLOC;
			goto tfrb;
		}
		if (fread(content->data_part4, 1, content->data_length4, f) < content->data_length4) goto tfrb;
	}
	else
	{
		content->data_length4 = 0;
		content->data_part4 = nullptr;
	}

	if (fread_word(f, &(content->stored_checksum)) < 0) goto tfrb;
	sum = compute_backup_sum(content, header_size);
	if (sum != content->stored_checksum)
	{
		tifiles_warning("Checksum mismatch in %s: computed: %0x04X / stored: %0x04X", filename, sum, content->stored_checksum);
	}
	content->checksum = sum;	// sum of all checksums but unused

	fclose(f);
	return 0;

tfrb:	// release on exit
	tifiles_critical("%s: error reading / understanding file %s", __FUNCTION__, filename);
	fclose(f);
tfrb2:
	tifiles_content_delete_backup(content);
	return ret;
}

static int check_device_type(uint8_t id)
{
	return tifiles_device_uses_ti8x_flash(id);
}

static int check_data_type(uint8_t device_type, uint8_t data_type)
{
	return (   tifiles_tifl_type_is_os(device_type, data_type)
	        || tifiles_tifl_type_is_app(device_type, data_type)
	        || tifiles_tifl_type_is_raw(device_type, data_type));
}

static CalcModel model_from_device_type(CalcModel filename_model, uint8_t device_type)
{
	if (tifiles_model_to_dev_type(filename_model) == device_type)
	{
		return filename_model;
	}
	switch (device_type)
	{
		case DEVICE_TYPE_73: return CALC_TI73;
		case DEVICE_TYPE_83P: return CALC_TI83P;
		case DEVICE_TYPE_CBL2: return CALC_CBL2;
		case DEVICE_TYPE_TIPRESENTER: return CALC_TIPRESENTER;
		default: return filename_model;
	}
}

/* Older libtifiles versions saved Z80 OS / FlashApp contents received from a
   calculator with flags and object type left at 0, even though the payload is
   Intel HEX. Those files were dispatched on hw_id == 0, so keep accepting them
   when the payload itself starts with an Intel HEX record (":" followed by the
   size, address and type hex digits). Binary payloads (TI-eZ80, bootcode,
   accessories) carry a non-zero hw_id or do not start with a record.
   Returns 1 for a legacy Intel HEX payload, 0 otherwise, -1 if @f could not be
   restored to the payload start. */
static int legacy_payload_is_intel_hex(FILE *f, const Ti8xFlash *content, long payload_end)
{
	char record[9];
	int ret = 0;

	if (content->hw_id != 0 || (content->flags & 1) || content->object_type != 0)
	{
		return 0;
	}

	const long start = ftell(f);
	if (start < 0 || payload_end - start < (long)sizeof(record))
	{
		return 0;
	}
	if (fread(record, 1, sizeof(record), f) == sizeof(record) && record[0] == ':')
	{
		ret = !0;
		for (unsigned int i = 1; i < sizeof(record); i++)
		{
			if (!g_ascii_isxdigit(record[i]))
			{
				ret = 0;
				break;
			}
		}
	}
	if (fseek(f, start, SEEK_SET) < 0)
	{
		return -1;
	}
	if (ret)
	{
		tifiles_info("Legacy TIFL header without the Intel HEX flag / object type: decoding the payload as Intel HEX");
	}
	return ret;
}

/* Position @f at the next member header. Some TIFL producers put an optional
   two-byte checksum between the declared payload and the following header. */
static int seek_next_tifl_header(FILE *f, long file_size)
{
	uint8_t signature[8];
	const long start = ftell(f);
	if (start < 0 || start > file_size)
	{
		return -1;
	}
	if (file_size - start < 8)
	{
		return 0;
	}
	if (fread(signature, 1, sizeof(signature), f) != sizeof(signature))
	{
		return -1;
	}
	if (!memcmp(signature, "**TIFL**", 8))
	{
		return fseek(f, start, SEEK_SET) < 0 ? -1 : 1;
	}
	if (file_size - start >= 10)
	{
		if (fseek(f, start + 2, SEEK_SET) < 0
		 || fread(signature, 1, sizeof(signature), f) != sizeof(signature))
		{
			return -1;
		}
		if (!memcmp(signature, "**TIFL**", 8))
		{
			return fseek(f, start + 2, SEEK_SET) < 0 ? -1 : 1;
		}
	}
	return fseek(f, start, SEEK_SET) < 0 ? -1 : 0;
}

static int get_native_app_name(const FlashContent *content, char *buffer, uint32_t buffer_size)
{
	const uint8_t *data, *name;
	uint32_t size, n;

	if (content->num_pages > 0)
	{
		data = content->pages[0]->data;
		size = content->pages[0]->size;
	}
	else
	{
		data = content->data_part;
		size = content->data_length;
	}

	if (size >= 6 && (data[0] & 0xf0) == 0x80 && data[1] == 0x0f)
	{
		const uint16_t app_type = (uint16_t)(data[0]) << 8;
		if (!tifiles_cert_field_find(data + 6, size - 6, app_type + 0x40, &name, &n))
		{
			if (n >= buffer_size)
			{
				n = buffer_size - 1;
			}
			memcpy(buffer, name, n);
			buffer[n] = 0;
			return 1;
		}
	}

	return 0;
}

// Community TI86U 1.0 profile. Keep this bounded parser separate from the legacy
// TI-HEX reader: that reader ignores per-record address gaps and payload bounds.
static int ti86_hex_digit(uint8_t c)
{
	if (c >= '0' && c <= '9') return c - '0';
	if (c >= 'A' && c <= 'F') return c - 'A' + 10;
	if (c >= 'a' && c <= 'f') return c - 'a' + 10;
	return -1;
}

static int ti86_read_os(FILE *f, const uint8_t *header, Ti8xFlash *content)
{
	const unsigned int name_length = header[16];
	if (content->model != CALC_TI86 ||
	    (content->model_dst != CALC_NONE && content->model_dst != CALC_TI86) ||
	    memcmp(header, "**TIFL**\1\0\1\210\0\0\0\0", 16) ||
	    name_length == 0 || name_length > 8 ||
	    header[48] != DEVICE_TYPE_86 || header[49] != TI86_AMS)
	{
		return ERR_INVALID_FILE;
	}
	bool digit = false;
	for (unsigned int i = 0; i < name_length; i++)
	{
		const uint8_t c = header[17 + i];
		if (c >= '0' && c <= '9') digit = true;
		else if (c == '.' && digit) digit = false;
		else return ERR_INVALID_FILE;
	}
	if (!digit) return ERR_INVALID_FILE;
	for (unsigned int i = 17 + name_length; i < 48; i++)
		if (header[i]) return ERR_INVALID_FILE;
	for (unsigned int i = 50; i < 74; i++)
		if (header[i]) return ERR_INVALID_FILE;
	const uint32_t payload_size = (uint32_t)header[74] | ((uint32_t)header[75] << 8) |
	                             ((uint32_t)header[76] << 16) | ((uint32_t)header[77] << 24);
	if (payload_size == 0 || payload_size > 4U * 1024 * 1024 || fseek(f, 0, SEEK_END)) return ERR_INVALID_FILE;
	if (ftell(f) != (long)(78 + payload_size) || fseek(f, 78, SEEK_SET)) return ERR_INVALID_FILE;
	uint8_t *text = (uint8_t *)g_malloc(payload_size);
	if (fread(text, 1, payload_size, f) != payload_size)
	{
		g_free(text);
		return ERR_FILE_IO;
	}
	// Allocate only complete page objects: the standard error cleanup expects
	// every slot below num_pages to be initialized.
	content->pages = (FlashPage **)g_malloc0(16 * sizeof(FlashPage *));
	for (unsigned int i = 0; i < 16; i++)
	{
		FlashPage *p = (FlashPage *)g_malloc0(sizeof(FlashPage));
		p->data = (uint8_t *)g_malloc(0x4000);
		p->addr = 0x4000;
		p->page = i;
		p->flag = 0x80;
		p->size = 0x4000;
		content->pages[content->num_pages++] = p;
	}
	int page = -1;
	unsigned int offset = 0, seen = 0;
	bool ended = false;
	uint32_t pos = 0;
	int result = ERR_INVALID_FILE;
	while (pos < payload_size)
	{
		const uint32_t start = pos;
		while (pos < payload_size && text[pos] != '\r' && text[pos] != '\n') pos++;
		const uint32_t length = pos - start;
		if (ended || length < 11 || length > 75 || !(length & 1) || text[start] != ':') break;
		uint8_t record[37];
		unsigned int sum = 0;
		const unsigned int bytes = (length - 1) / 2;
		bool valid = true;
		for (unsigned int i = 0; i < bytes; i++)
		{
			const int hi = ti86_hex_digit(text[start + 1 + 2*i]);
			const int lo = ti86_hex_digit(text[start + 2 + 2*i]);
			if (hi < 0 || lo < 0) { valid = false; break; }
			record[i] = (hi << 4) | lo;
			sum += record[i];
		}
		if (!valid || (sum & 255) || record[0] + 5U != bytes) break;
		const unsigned int size = record[0];
		const unsigned int address = (record[1] << 8) | record[2];
		if (record[3] == 2)
		{
			if (size != 2 || address != 0 || (page >= 0 && offset != 0x4000)) break;
			page = (record[4] << 8) | record[5];
			if (page >= 16 || (seen & (1U << page))) break;
			seen |= 1U << page;
			offset = 0;
		}
		else if (record[3] == 0)
		{
			if (page < 0 || !size || address != 0x4000 + offset || offset + size > 0x4000) break;
			memcpy(content->pages[page]->data + offset, record + 4, size);
			offset += size;
		}
		else if (record[3] == 1)
		{
			if (size || address || seen != 0xffff || offset != 0x4000) break;
			ended = true;
		}
		else break;
		if (pos < payload_size)
		{
			const uint8_t separator = text[pos++];
			if (separator == '\r' && pos < payload_size && text[pos] == '\n') pos++;
		}
		if (ended && pos == payload_size) result = 0;
	}
	g_free(text);
	if (result) return result;
	content->model_dst = CALC_TI86;
	content->revision_major = 1;
	content->flags = 1;
	content->object_type = 0x88;
	memcpy(content->name, header + 17, name_length);
	content->name[name_length] = 0;
	content->device_type = DEVICE_TYPE_86;
	content->data_type = TI86_AMS;
	content->data_length = 0x40000;
	return 0;
}

/**
 * ti8x_file_read_flash:
 * @filename: name of flash file to open.
 * @content: where to store the file content.
 *
 * Load the flash file into a #FlashContent structure.
 *
 * Structure content must be freed with #tifiles_content_delete_flash when
 * no longer used. If error occurs, the structure content is released for you.
 *
 * Return value: an error code, 0 otherwise.
 **/
int ti8x_file_read_flash(const char *filename, Ti8xFlash *head)
{
	FILE *f;
	Ti8xFlash *content = head;
	char signature[9];
	char varname[VARNAME_MAX];
	long file_size;
	int ret = ERR_FILE_IO;

	if (head == nullptr)
	{
		tifiles_critical("%s: an argument is NULL", __FUNCTION__);
		return ERR_INVALID_FILE;
	}

	if (!tifiles_file_is_flash(filename) && !tifiles_file_has_tifl_header(filename, NULL, NULL))
	{
		ret = ERR_INVALID_FILE;
		goto tfrf2;
	}

	f = g_fopen(filename, "rb");
	if (f == nullptr)
	{
		tifiles_info("Unable to open this file: %s", filename);
		ret = ERR_FILE_OPEN;
		goto tfrf2;
	}
	if (fseek(f, 0, SEEK_END) < 0 || (file_size = ftell(f)) < 0 || fseek(f, 0, SEEK_SET) < 0)
	{
		goto tfrf;
	}

	// Route the TI-86 community profile before the permissive legacy reader.
	// Both the extension/model and the owner must agree; other models keep
	// their existing container path, including historical multi-object files.
	{
		uint8_t header[78] = {};
		const size_t count = fread(header, 1, sizeof(header), f);
		rewind(f);
		head->model = tifiles_file_get_model(filename);
		if (head->model == CALC_TI86 || (count == sizeof(header) && header[48] == DEVICE_TYPE_86))
		{
			ret = count == sizeof(header) ? ti86_read_os(f, header, head) : ERR_INVALID_FILE;
			fclose(f);
			if (ret) tifiles_content_delete_flash(head);
			return ret;
		}
	}

	for (content = head;; content = content->next) 
	{
		uint8_t varname_length;
		const CalcModel filename_model = tifiles_file_get_model(filename);

		if (fread_8_chars(f, signature) < 0) goto tfrf;
		if (strcmp(signature, "**TIFL**"))
		{
			ret = ERR_INVALID_FILE;
			goto tfrf;
		}
		if (fread_byte(f, &(content->revision_major)) < 0) goto tfrf;
		if (fread_byte(f, &(content->revision_minor)) < 0) goto tfrf;
		if (fread_byte(f, &(content->flags)) < 0) goto tfrf;
		if (fread_byte(f, &(content->object_type)) < 0) goto tfrf;
		if (fread_byte(f, &(content->revision_day)) < 0) goto tfrf;
		if (fread_byte(f, &(content->revision_month)) < 0) goto tfrf;
		if (fread_word(f, &(content->revision_year)) < 0) goto tfrf;
		if (fread_byte(f, &varname_length) < 0) goto tfrf;
		if (varname_length > 31)
		{
			ret = ERR_INVALID_FILE;
			goto tfrf;
		}
		memset(varname, 0, sizeof(varname));
		if (fread(varname, 1, 31, f) < 31) goto tfrf;
		varname[varname_length] = 0;
		if (fread_byte(f, &(content->device_type)) < 0) goto tfrf;
		if (fread_byte(f, &(content->data_type)) < 0) goto tfrf;
		if (fskip(f, 23) < 0) goto tfrf;
		if (fread_byte(f, &(content->hw_id)) < 0) goto tfrf;
		if (fread_long(f, &content->data_length) < 0) goto tfrf;

		if (!check_device_type(content->device_type))
		{
			ret = ERR_INVALID_FILE;
			goto tfrf;
		}
		if (!check_data_type(content->device_type, content->data_type))
		{
			ret = ERR_INVALID_FILE;
			goto tfrf;
		}
		content->model = model_from_device_type(filename_model, content->device_type);
		// TODO: modify this code if TI ever makes a TI-eZ80 model with more than 4 MB of Flash memory...
		if (content->data_length > 4U * 1024 * 1024 - 16384)
		{
			// Data length larger than Flash memory size - boot code sector size doesn't look right.
			ret = ERR_INVALID_FILE;
			goto tfrf;
		}
		const uint32_t encoded_length = content->data_length;
		const long payload_start = ftell(f);
		if (   payload_start < 0
		    || payload_start > file_size
		    || encoded_length > (uint32_t)(file_size - payload_start))
		{
			ret = ERR_INVALID_FILE;
			goto tfrf;
		}
		const long payload_end = payload_start + (long)encoded_length;

		if (tifiles_tifl_type_is_raw(content->device_type, content->data_type))
		{
			// get data like TI9X
			content->data_part = (uint8_t *)g_malloc0(content->data_length + 256);
			if (content->data_part == nullptr) 
			{
				ret = ERR_MALLOC;
				goto tfrf;
			}

			memset(content->data_part, 0xff, content->data_length + 256);
			if (fread(content->data_part, 1, content->data_length, f) < content->data_length) goto tfrf;

			content->next = nullptr;
		}
		else if (   tifiles_tifl_type_is_os(content->device_type, content->data_type)
		         || tifiles_tifl_type_is_app(content->device_type, content->data_type))
		{
			int is_intel_hex = tifiles_tifl_payload_is_intel_hex(content->flags, content->object_type);
			if (!is_intel_hex)
			{
				is_intel_hex = legacy_payload_is_intel_hex(f, content, payload_end);
				if (is_intel_hex < 0) goto tfrf;
			}
			if (is_intel_hex)
			{
				// This looks like a TI-Z80-style OS / FlashApp, let's try to parse Intel Hex format.

				// reset/initialize block reader
				hex_block_read(nullptr, 0, nullptr, nullptr, nullptr, nullptr, nullptr);
				content->pages = nullptr;

				// TODO: modify this code if TI ever makes a TI-Z80 model with more than 256 Flash pages...
				content->pages = (FlashPage **)g_malloc0((256+1) * sizeof(Ti8xFlashPage *));
				if (content->pages == nullptr)
				{
					ret = ERR_MALLOC;
					goto tfrf;
				}

				// read FLASH pages
				content->data_length = 0;
				for (unsigned int i = 0;;)
				{
					uint16_t size;
					uint16_t addr;
					uint16_t page;
					uint8_t flag = 0x80;
					uint8_t data[FLASH_PAGE_SIZE];
					FlashPage* fp;

					const int hex_ret = hex_block_read(f, payload_end, &size, &addr, &flag, data, &page);
					if (hex_ret == EOF)
					{
						break;
					}
					if (hex_ret < 0 || size == 0 || size > FLASH_PAGE_SIZE)
					{
						ret = ERR_INVALID_FILE;
						goto tfrf;
					}
					if (i >= 256)
					{
						// More than 256 Flash pages in a TI-Z80 OS / FlashApp: this looks wrong.
						ret = ERR_INVALID_FILE;
						goto tfrf;
					}

					fp = content->pages[i] = (FlashPage *)g_malloc0(sizeof(FlashPage));
					if (fp == nullptr)
					{
						ret = ERR_MALLOC;
						goto tfrf;
					}
					content->num_pages = i + 1;
					fp->data = (uint8_t *) g_malloc0(FLASH_PAGE_SIZE);
					if (fp->data == nullptr)
					{
						ret = ERR_MALLOC;
						goto tfrf;
					}
					memset(fp->data, 0xff, FLASH_PAGE_SIZE);

					fp->addr = addr;
					fp->page = page;
					fp->flag = flag;
					fp->size = size;
					memcpy(fp->data, data, size);

					content->data_length += size;
					i++;
				}
				content->next = nullptr;
			}
			else
			{
				// Binary bootcode, certificate-style OS/application data, or other flat payload.

				content->data_part = (uint8_t *)g_malloc0(content->data_length + 1);
				if (content->data_part == nullptr)
				{
					ret = ERR_MALLOC;
					goto tfrf;
				}

				if (fread(content->data_part, 1, content->data_length, f) < content->data_length) goto tfrf;
				content->next = nullptr;
			}
		}

		if (content->data_type == TI83p_APPL)
		{
			// Determine the app name from the internal header if possible.
			if (!get_native_app_name(content, varname, sizeof(varname)))
			{
				tifiles_warning("unable to determine app name from header");
			}
		}

		if (content->model_dst == CALC_NONE)
		{
			content->model_dst = content->model;
		}
		ticonv_varname_from_tifile_sn(content->model_dst, varname, content->name, sizeof(content->name), content->data_type);
		if (fseek(f, payload_end, SEEK_SET) < 0) goto tfrf;

		// Check for another member, allowing the optional two-byte checksum.
		const int has_next = seek_next_tifl_header(f, file_size);
		if (has_next < 0) goto tfrf;
		if (!has_next)
		{
			break;
		}

		content->next = (Ti8xFlash *)g_malloc0(sizeof(Ti8xFlash));
		if (content->next == nullptr) 
		{
			ret = ERR_MALLOC;
			goto tfrf;
		}
	}

	fclose(f);
	return 0;

tfrf:	// release on exit
	tifiles_critical("%s: error reading / understanding file %s", __FUNCTION__, filename);
	fclose(f);
tfrf2:
	tifiles_content_delete_flash(head);
	return ret;
}

/***********/
/* Writing */
/***********/

/**
 * ti8x_file_write_regular:
 * @filename: name of single/group file where to write or NULL.
 * @content: the file content to write.
 * @real_filename: pointer address or NULL. Must be freed if needed when no longer needed.
 *
 * Write one (or several) variable(s) into a single (group) file. If filename is set to NULL,
 * the function build a filename from varname and allocates resulting filename in %real_fname.
 * %filename and %real_filename can be NULL but not both !
 *
 * %real_filename must be freed when no longer used.
 *
 * Return value: an error code, 0 otherwise.
 **/
int ti8x_file_write_regular(const char *fname, Ti8xRegular *content, char **real_fname)
{
	unsigned int i;
	uint16_t sum = 0;
	char *filename = nullptr;
	uint32_t data_length;
	uint16_t packet_length = 0x0B;
	uint8_t name_length = 8;

	if (content->entries == nullptr)
	{
		tifiles_warning("%s: skipping content with NULL content->entries", __FUNCTION__);
		return 0;
	}

	// Compute data length now, so as to be able to bail out immediately if we know the data won't fit.
	for (i = 0, data_length = 0; i < content->num_entries; i++)
	{
		const VarEntry *entry = content->entries[i];
		if (entry == nullptr)
		{
			tifiles_warning("%s: skipping null content entry %u", __FUNCTION__, i);
			continue;
		}

		if (content->model == CALC_TI82 || content->model == CALC_TI73)
		{
			data_length += entry->size + 15;
		}
		else if (content->model == CALC_TI83)
		{
			data_length += entry->size + 15;
		}
		else if (content->model == CALC_TI85)
		{
			data_length += entry->size + 8 + (uint32_t)strlen(entry->name);
		}
		else if (content->model == CALC_TI86)
		{
			data_length += entry->size + 16;
		}
		else if (is_ti83p(content->model))
		{
			data_length += entry->size + 17;
		}
	}
	if (data_length > 65535)
	{
		return ERR_GROUP_SIZE;
	}

	if (fname != nullptr)
	{
		filename = g_strdup(fname);
		if (filename == nullptr)
		{
			return ERR_MALLOC;
		}
	}
	else
	{
		if (content->entries[0])
		{
			filename = tifiles_build_filename(content->model_dst, content->entries[0]);
		}
		else
		{
			tifiles_warning("%s: asked to build a filename from null content->entries[0], bailing out", __FUNCTION__);
			if (real_fname != nullptr)
			{
				*real_fname = nullptr;
			}
			return 0;
		}
		if (real_fname != nullptr)
		{
			*real_fname = g_strdup(filename);
		}
	}

	FILE* f = g_fopen(filename, "wb");
	if (f == nullptr) 
	{
		tifiles_info( "Unable to open this file: %s", filename);
		g_free(filename);
		return ERR_FILE_OPEN;
	}

	// write header
	if (fwrite_8_chars(f, tifiles_calctype2signature(content->model)) < 0) goto tfwr;
	if (fwrite(content->model == CALC_TI85 ? fsignature85 : fsignature8x, 1, 3, f) < 3) goto tfwr;
	if (fwrite_n_bytes(f, 42, (uint8_t *)content->comment) < 0) goto tfwr;

	if (fwrite_word(f, (uint16_t) data_length) < 0) goto tfwr;

	// write data section
	for (i = 0, sum = 0; i < content->num_entries; i++) 
	{
		const VarEntry *entry = content->entries[i];
		char varname[VARNAME_MAX];

		if (content->model == CALC_TI85)
		{
			packet_length = 4 + (uint16_t)strlen(entry->name);	//offset to data length
		}
		else if (content->model == CALC_TI86)
		{
			packet_length = 0x0C;
		}
		else if (is_ti83p(content->model))
		{
			packet_length = 0x0D;
		}
		else
		{
			packet_length = 0x0B;
 		}

		if (fwrite_word(f, packet_length) < 0) goto tfwr;
		if (fwrite_word(f, (uint16_t)entry->size) < 0) goto tfwr;
		if (fwrite_byte(f, entry->type) < 0) goto tfwr;
		memset(varname, 0, sizeof(varname));
		ticonv_varname_to_tifile_sn(content->model_dst, entry->name, varname, sizeof(varname), entry->type);
		if (is_ti8586(content->model)) 
		{
			name_length = (uint8_t)strlen(varname);
			if (fwrite_byte(f, (uint8_t)name_length) < 0) goto tfwr;
			if (content->model == CALC_TI85)
			{
				if (fwrite_n_chars(f, name_length, varname) < 0) goto tfwr;
			}
			else
			{
				if (fwrite_n_chars2(f, 8, varname) < 0) goto tfwr; // space padded
			}
		}
		else
		{
			if (fwrite_n_chars(f, 8, varname) < 0) goto tfwr;
		}
		if (is_ti83p(content->model))
		{
			const uint16_t attr = (uint16_t)((entry->attr == ATTRB_ARCHIVED) ? 0x8000U : 0U) + (uint16_t)entry->version;
			if (fwrite_word(f, attr) < 0) goto tfwr;
			sum += MSB(attr);
			sum += LSB(attr);
		}
		if (fwrite_word(f, (uint16_t)entry->size) < 0) goto tfwr;
		if (fwrite(entry->data, 1, entry->size, f) < entry->size) goto tfwr;

		sum += packet_length;
		sum += MSB(entry->size);
		sum += LSB(entry->size);
		sum += entry->type;
		if (is_ti8586(content->model))
		{
			sum += (uint16_t)strlen(entry->name);
		}
		sum += tifiles_checksum((uint8_t *)varname, name_length);
		if (content->model == CALC_TI86)
		{
			sum += (uint16_t)((8U - name_length) * ' ');
		}
		sum += MSB(entry->size);
		sum += LSB(entry->size);
		sum += tifiles_checksum(entry->data, entry->size);
	}

	//checksum is the sum of all bytes in the data section
	content->checksum = sum;
	if (fwrite_word(f, content->checksum) < 0) goto tfwr;

	g_free(filename);
	fclose(f);
	return 0;

tfwr:	// release on exit
	tifiles_critical("%s: error writing file %s", __FUNCTION__, filename);
	g_free(filename);
	fclose(f);
	return ERR_FILE_IO;
}

/**
 * ti8x_file_write_backup:
 * @filename: name of backup file where to write.
 * @content: the file content to write.
 *
 * Write content to a backup file.
 *
 * Return value: an error code, 0 otherwise.
 **/
int ti8x_file_write_backup(const char *filename, Ti8xBackup *content)
{
	uint16_t header_size;

	if (filename == nullptr || content == nullptr)
	{
		tifiles_critical("%s: an argument is NULL", __FUNCTION__);
		return ERR_INVALID_FILE;
	}

	uint32_t data_length = content->data_length1 + content->data_length2 + content->data_length3 + 17;
	if (content->model == CALC_TI86)
	{
		data_length += content->data_length4;
	}

	if (data_length > 65535)
	{
		return ERR_GROUP_SIZE;
	}

	FILE* f = g_fopen(filename, "wb");
	if (f == nullptr) 
	{
		tifiles_info( "Unable to open this file: %s", filename);
		return ERR_FILE_OPEN;
	}
	// write header
	if (fwrite_8_chars(f, tifiles_calctype2signature(content->model)) < 0) goto tfwb;
	if (fwrite(content->model == CALC_TI85 ? fsignature85 : fsignature8x, 1, 3, f) < 3) goto tfwb;
	if (fwrite_n_bytes(f, 42, (uint8_t *)content->comment) < 0) goto tfwb;
	if (fwrite_word(f, (uint16_t)data_length) < 0) goto tfwb;

	// Use the old-style header for versions 0 to 5 (84+ OS 2.48 and
	// earlier), for compatibility with older versions of libtifiles
	// that assume the header is always 9 bytes.  Backups from newer
	// OSes (2.53 and later) are incompatible in both directions, so a
	// new format is needed for version 6 and above.
	if ((content->version & ~0x20) <= 0x05)
	{
		header_size = 9;
	}
	else
	{
		header_size = 12;
	}

	// write backup header
	if (fwrite_word(f, header_size) < 0) goto tfwb;
	if (fwrite_word(f, content->data_length1) < 0) goto tfwb;
	if (fwrite_byte(f, content->type) < 0) goto tfwb;
	if (fwrite_word(f, content->data_length2) < 0) goto tfwb;
	if (fwrite_word(f, content->data_length3) < 0) goto tfwb;
	if (content->model != CALC_TI86)
	{
		if (fwrite_word(f, content->mem_address) < 0) goto tfwb;
	}
	else
	{
		if (fwrite_word(f, content->data_length4) < 0) goto tfwb;
	}
	if (header_size == 12)
	{
		if (fwrite_word(f, 0) < 0) goto tfwb;
		if (fwrite_byte(f, content->version) < 0) goto tfwb;
	}

	// write data num_entries
	if (fwrite_word(f, content->data_length1) < 0) goto tfwb;
	if (fwrite(content->data_part1, 1, content->data_length1, f) < content->data_length1) goto tfwb;
	if (fwrite_word(f, content->data_length2) < 0) goto tfwb;
	if (fwrite(content->data_part2, 1, content->data_length2, f) < content->data_length2) goto tfwb;
	if (content->data_length3)	// TI86: can be NULL
	{
		if (fwrite_word(f, content->data_length3) < 0) goto tfwb;
	}
	if (fwrite(content->data_part3, 1, content->data_length3, f) < content->data_length3) goto tfwb;
	if (content->model == CALC_TI86)
	{
		if (fwrite_word(f, content->data_length4) < 0) goto tfwb;
		if (fwrite(content->data_part4, 1, content->data_length4, f) < content->data_length4) goto tfwb;
	}

	// checksum = sum of all bytes in bachup headers and data num_entries
	content->checksum = compute_backup_sum(content, header_size);
	if (fwrite_word(f, content->checksum) < 0) goto tfwb;

	fclose(f);
	return 0;

tfwb:	// release on exit
	tifiles_critical("%s: error writing file %s", __FUNCTION__, filename);
	fclose(f);
	return ERR_FILE_IO;
}

/**
 * ti8x_file_write_flash:
 * @filename: name of flash file where to write.
 * @content: the file content to write.
 * @real_filename: pointer address or NULL. Must be freed if needed when no longer needed.
 *
 * Write content to a flash file (os or app).
 *
 * Return value: an error code, 0 otherwise.
 **/
int ti8x_file_write_flash(const char *fname, Ti8xFlash *head, char **real_fname)
{
	const Ti8xFlash *content = head;
	unsigned int i;
	char *filename;
	char varname[32];

	if (head == nullptr)
	{
		tifiles_critical("%s: head is NULL", __FUNCTION__);
		return ERR_INVALID_FILE;
	}

	if (fname)
	{
		filename = g_strdup(fname);
		if (filename == nullptr)
		{
			return ERR_MALLOC;
		}
	}
	else
	{
		VarEntry ve{};

		for (content = head; content != nullptr; content = content->next)
		{
			if (   tifiles_tifl_type_is_os(content->device_type, content->data_type)
			    || tifiles_tifl_type_is_app(content->device_type, content->data_type))
			{
				break;
			}
		}
		if (content == nullptr)
		{
			tifiles_critical("%s: content is NULL", __FUNCTION__);
			return ERR_BAD_FILE;
		}

		strncpy(ve.name, content->name, sizeof(ve.name) - 1);
		ve.name[sizeof(ve.name) - 1] = 0;
		ve.type = content->data_type;

		// TI Presenter has no variable-name charset for filename conversion.
		if (content->model_dst == CALC_TIPRESENTER)
		{
			filename = g_strconcat("TI-Presenter.", tifiles_fext_of_flash_os(CALC_TIPRESENTER), nullptr);
		}
		else
		{
			filename = tifiles_build_filename(content->model_dst, &ve);
		}
		if (real_fname != nullptr)
		{
			*real_fname = g_strdup(filename);
		}
	}

	FILE* f = g_fopen(filename, "wb");
	if (f == nullptr) 
	{
		tifiles_info("Unable to open this file: %s", filename);
		g_free(filename);
		return ERR_FILE_OPEN;
	}

	for (content = head; content != nullptr; content = content->next) 
	{
		const int write_intel_hex = (content->pages != nullptr)
		                         || tifiles_tifl_payload_is_intel_hex(content->flags, content->object_type);
		const uint8_t output_flags = write_intel_hex ? (uint8_t)(content->flags | 1) : content->flags;
		const uint8_t output_object_type = write_intel_hex ? 0x88 : content->object_type;

		// header
		if (fwrite_8_chars(f, "**TIFL**") < 0) goto tfwf;
		if (fwrite_byte(f, content->revision_major) < 0) goto tfwf;
		if (fwrite_byte(f, content->revision_minor) < 0) goto tfwf;
		if (fwrite_byte(f, output_flags) < 0) goto tfwf;
		if (fwrite_byte(f, output_object_type) < 0) goto tfwf;
		if (fwrite_byte(f, content->revision_day) < 0) goto tfwf;
		if (fwrite_byte(f, content->revision_month) < 0) goto tfwf;
		if (fwrite_word(f, content->revision_year) < 0) goto tfwf;

		memset(varname, 0, sizeof(varname));
		ticonv_varname_to_tifile_sn(content->model_dst, content->name, varname, sizeof(varname), content->data_type);
		if (content->data_type == TI83p_APPL)
		{
			// Determine the app name from the internal header if possible.
			get_native_app_name(content, varname, sizeof(varname));
		}
		if (fwrite_byte(f, (uint8_t) strlen(varname)) < 0) goto tfwf;
		if (fwrite(varname, 1, 31, f) < 31) goto tfwf;
		if (fwrite_byte(f, content->device_type) < 0) goto tfwf;
		if (fwrite_byte(f, content->data_type) < 0) goto tfwf;
		for (i = 0; i < 23; i++)
		{
			if (fwrite_byte(f, 0) < 0) goto tfwf;
		}
		if (fwrite_byte(f, content->hw_id) < 0) goto tfwf;
		const long pos = ftell(f);
		if (pos == -1L) goto tfwf;
		if (fwrite_long(f, content->data_length) < 0) goto tfwf;

		// data
		if (tifiles_tifl_type_is_raw(content->device_type, content->data_type))
		{
			if (fwrite(content->data_part, 1, content->data_length, f) < content->data_length) goto tfwf;
		}
		else if (   tifiles_tifl_type_is_os(content->device_type, content->data_type)
		         || tifiles_tifl_type_is_app(content->device_type, content->data_type))
		{
			// write
			if (write_intel_hex)
			{
				int bytes_written = 0;
				// TI-Z80-style OS / FlashApp, let's write Intel Hex format.
				for (i = 0; content->pages != nullptr && i < content->num_pages; i++)
				{
					int extra_bytes = 0;

					uint16_t page_length = content->pages[i]->size;

					if (   content->data_type == TI83p_APPL && i == content->num_pages - 1
					    && content->pages[0]->data[0] == 0x80 && content->pages[0]->data[1] == 0x0f)
					{
						/* Flash app signing programs will usually add some
						   padding to the end of the app, and some programs
						   seem to expect that padding to be there.

						   The following is designed to mimic the behavior
						   of these programs, padding to 96 bytes beyond the
						   end of the application proper. */

						/* get actual app length */
						const uint32_t app_length = 6 + ((((uint32_t)(content->pages[0]->data[2])) << 24)
						                                 | (((uint32_t)(content->pages[0]->data[3])) << 16)
						                                 | (((uint32_t)(content->pages[0]->data[4])) << 8)
						                                 | ((uint32_t)(content->pages[0]->data[5])));

						/* remove any existing padding */
						while (page_length > 0 && content->pages[i]->data[page_length - 1] == 0xff)
						{
							page_length--;
						}

						extra_bytes = (int)app_length + 96 - i * 0x4000 - page_length;

						/* don't add padding beyond the end of the page */
						if (page_length + extra_bytes >= 0x3fff)
						{
							extra_bytes = 0x3fff - page_length;
						}

						if (extra_bytes < 0)
						{
							extra_bytes = 0;
						}
						else if (extra_bytes > 96)
						{
							extra_bytes = 96;
						}
					}

					bytes_written += hex_block_write(f,
					  page_length, content->pages[i]->addr,
					  content->pages[i]->flag, content->pages[i]->data,
					  content->pages[i]->page, (uint16_t)extra_bytes); // 0 <= extra_bytes <= 96, per the above.
				}

				// final block
				bytes_written += hex_block_write(f, 0, 0, 0, nullptr, 0, 0);
				const long end_pos = ftell(f);
				if (end_pos < 0 || fseek(f, pos, SEEK_SET)) goto tfwf;
				if (fwrite_long(f, bytes_written) < 0) goto tfwf;
				if (fseek(f, end_pos, SEEK_SET)) goto tfwf;
			}
			else
			{
				// This looks like a TI-68k-style OS / FlashApp, containing flat data.
				if (fwrite(content->data_part, 1, content->data_length, f) < content->data_length) goto tfwf;
			}
		}
	}

	g_free(filename);
	fclose(f);
	return 0;

tfwf:	// release on exit
	tifiles_critical("%s: error writing file %s", __FUNCTION__, filename);
	g_free(filename);
	fclose(f);
	return ERR_FILE_IO;
}


/**************/
/* Displaying */
/**************/

/**
 * ti8x_content_display_backup:
 * @content: a Ti8xBackup structure.
 *
 * Display fields of a Ti8xBackup structure.
 *
 * Return value: an error code, 0 otherwise.
 **/
int ti8x_content_display_backup(Ti8xBackup *content)
{
	if (content == nullptr)
	{
		tifiles_critical("%s(NULL)", __FUNCTION__);
		return ERR_INVALID_FILE;
	}

	tifiles_info("BackupContent for TI-8x: %p", content);
	tifiles_info("Model:          %02X (%d)", (unsigned int)content->model, content->model);
	tifiles_info("Signature:      %s", tifiles_calctype2signature(content->model));
	tifiles_info("Comment:        %s", content->comment);
	tifiles_info("Type:           %02X (%s)", content->type, tifiles_vartype2string(content->model, content->type));
	tifiles_info("Version:        %02X (%u)", content->version, content->version);
	tifiles_info("Mem address:    %04X (%u)", content->mem_address, content->mem_address);

	tifiles_info("data_length1:   %04X (%u)", content->data_length1, content->data_length1);
	tifiles_info("data_part1:     %p", content->data_part1);
	tifiles_info("data_length2:   %04X (%u)", content->data_length2, content->data_length2);
	tifiles_info("data_part2:     %p", content->data_part2);
	tifiles_info("data_length3:   %04X (%u)", content->data_length3, content->data_length3);
	tifiles_info("data_part3:     %p", content->data_part3);

	if (content->model == CALC_TI86)
	{
		tifiles_info("data_length4:   %04X (%u)", content->data_length4, content->data_length4);
		tifiles_info("data_part4:     %p", content->data_part4);
	}

	tifiles_info("Checksum:       %04X (%u)", content->checksum, content->checksum);

	return 0;
}

/**
 * ti8x_content_display_flash:
 * @content: a Ti8xFlash structure.
 *
 * Display fields of a Ti8xFlash structure.
 *
 * Return value: an error code, 0 otherwise.
 **/
int ti8x_content_display_flash(Ti8xFlash *content)
{
	for (Ti8xFlash* ptr = content; ptr != nullptr; ptr = ptr->next)
	{
		tifiles_info("FlashContent for TI-8x: %p", ptr);
		tifiles_info("Model:           %02X (%d)", (unsigned int)ptr->model, ptr->model);
		tifiles_info("Signature:       %s", tifiles_calctype2signature(ptr->model));
		tifiles_info("model_dst:       %02X (%d)", (unsigned int)ptr->model_dst, ptr->model_dst);
		tifiles_info("Revision:        %u.%u", ptr->revision_major, ptr->revision_minor);
		tifiles_info("Flags:           %02X", ptr->flags);
		tifiles_info("Object type:     %02X", ptr->object_type);
		tifiles_info("Date:            %02X/%02X/%02X%02X", ptr->revision_day, ptr->revision_month, ptr->revision_year & 0xff, (ptr->revision_year & 0xff00) >> 8);
		tifiles_info("Name:            %s", ptr->name);
		const char *device = "unknown";
		switch (ptr->device_type)
		{
			case DEVICE_TYPE_83P: device = "ti83+"; break;
			case DEVICE_TYPE_73: device = "ti73"; break;
			case DEVICE_TYPE_CBL2: device = "cbl2/labpro"; break;
			case DEVICE_TYPE_TIPRESENTER: device = "ti-presenter"; break;
		}
		tifiles_info("Device type:     %s", device);
		switch (ptr->data_type)
		{
			case 0x23:
				tifiles_info("Data type:       OS data");
				break;
			case 0x24:
			case 0x29:
				tifiles_info("Data type:       APP data");
				break;
			case 0x20:
			case 0x25:
				tifiles_info("Data type:       certificate");
				break;
			case 0x26:
				tifiles_info("Data type:       ID list");
				break;
			case 0x27:
				tifiles_info("Data type:       certificate memory");
				break;
			case 0x28:
				tifiles_info("Data type:       unit certificate");
				break;
			case 0x3E:
				tifiles_info("Data type:       license");
				break;
			case 0xF0:
				tifiles_info("Data type:       information");
				break;
			default:
				tifiles_info("Data type:       Unknown (send mail to tilp-users@lists.sf.net)");
				break;
		}
		tifiles_info("Hardware ID:     %02X (%u)", ptr->hw_id, ptr->hw_id);
		tifiles_info("Length:          %08X (%u)", ptr->data_length, ptr->data_length);
		tifiles_info("Data:            %p", ptr->data_part);
		tifiles_info("Number of pages: %u", ptr->num_pages);
		tifiles_info("Pages:           %p", ptr->pages);
		tifiles_info("Next:            %p", ptr->next);
	}

	return 0;
}

/**
 * ti8x_file_display:
 * @filename: a TI file.
 *
 * Determine file class and display internal content.
 *
 * Return value: an error code, 0 otherwise.
 **/
int ti8x_file_display(const char *filename)
{
	int ret;

	if (tifiles_file_is_flash(filename)) 
	{
		Ti8xFlash* content3 = tifiles_content_create_flash(CALC_TI83P);
		ret = ti8x_file_read_flash(filename, content3);
		if (!ret)
		{
			ti8x_content_display_flash(content3);
			tifiles_content_delete_flash(content3);
		}
	} 
	else if (tifiles_file_is_regular(filename)) 
	{
		Ti8xRegular* content1 = tifiles_content_create_regular(CALC_NONE);
		ret = ti8x_file_read_regular(filename, content1);
		if (!ret)
		{
			tifiles_file_display_regular(content1);
			tifiles_content_delete_regular(content1);
		}
	} 
	else if (tifiles_file_is_backup(filename)) 
	{
		Ti8xBackup* content2 = tifiles_content_create_backup(CALC_NONE);
		ret = ti8x_file_read_backup(filename, content2);
		if (!ret)
		{
			ti8x_content_display_backup(content2);
			tifiles_content_delete_backup(content2);
		}
	}
	else 
	{
		tifiles_info("Unknown file type !");
		return ERR_BAD_FILE;
	}

	return ret;
}

#endif
