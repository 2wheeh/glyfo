// Transform-only WOFF2 preprocessor backed by upstream google/woff2.
//
// Performs SFNT parsing, glyph normalization (including automatic short->long
// loca promotion and head.flags bit 11), glyf/loca transformation (including
// OVERLAP_SIMPLE bitmap preservation), and WOFF2 header + table directory
// serialization without running Brotli compression inside WASM.
//
// The JS host compresses `transformed_tables` with Node's native `node:zlib`
// (`BROTLI_MODE_FONT`) and patches header offsets 8 (`length`) and 20
// (`totalCompressedSize`).

#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <limits>
#include <vector>

#include "font.h"
#include "normalize.h"
#include "round.h"
#include "store_bytes.h"
#include "table_tags.h"
#include "transform.h"
#include "variable_length.h"
#include "woff2_common.h"

namespace {

constexpr size_t kWoff2HeaderSize = 48;

int KnownTableIndex(uint32_t tag) {
  for (int i = 0; i < 63; ++i) {
    if (tag == woff2::kKnownTags[i]) {
      return i;
    }
  }
  return 63;
}

void StoreTableEntry(const woff2::Table& table, size_t* offset, uint8_t* dst) {
  const uint8_t flag_byte =
      static_cast<uint8_t>((table.flags & 0xC0u) | KnownTableIndex(table.tag));
  dst[(*offset)++] = flag_byte;
  if ((flag_byte & 0x3Fu) == 0x3Fu) {
    woff2::StoreU32(table.tag, offset, dst);
  }
  woff2::StoreBase128(table.src_length, offset, dst);
  if ((table.flags & woff2::kWoff2FlagsTransform) != 0) {
    woff2::StoreBase128(table.transform_length, offset, dst);
  }
}

size_t TableEntrySize(const woff2::Table& table) {
  const uint8_t flag_byte = static_cast<uint8_t>(KnownTableIndex(table.tag));
  size_t size = ((flag_byte & 0x3Fu) != 0x3Fu) ? 1 : 5;
  size += woff2::Base128Size(table.src_length);
  if ((table.flags & woff2::kWoff2FlagsTransform) != 0) {
    size += woff2::Base128Size(table.transform_length);
  }
  return size;
}

bool ComputeUncompressedLength(const woff2::Font& font, uint32_t* out_size) {
  uint64_t size = woff2::kSfntHeaderSize +
                  static_cast<uint64_t>(woff2::kSfntEntrySize) * font.num_tables;
  for (const auto& entry : font.tables) {
    const woff2::Font::Table& table = entry.second;
    if ((table.tag & 0x80808080u) != 0) {
      continue;
    }
    const uint64_t rounded = woff2::Round4(static_cast<uint64_t>(table.length));
    if (rounded < table.length ||
        size > std::numeric_limits<uint32_t>::max() - rounded) {
      return false;
    }
    size += rounded;
  }
  if (size > std::numeric_limits<uint32_t>::max()) {
    return false;
  }
  *out_size = static_cast<uint32_t>(size);
  return true;
}

struct GlyfoPreparedWoff2 {
  uint8_t* header_and_dir;
  uint32_t header_and_dir_len;
  uint8_t* transformed_tables;
  uint32_t transformed_tables_len;
};

static_assert(sizeof(GlyfoPreparedWoff2) == 16,
              "wasm32 JS ABI expects four 32-bit fields in GlyfoPreparedWoff2");

}  // namespace

extern "C" {

void glyfo_prepare_result_free(GlyfoPreparedWoff2* result) {
  if (result == nullptr) {
    return;
  }
  std::free(result->header_and_dir);
  std::free(result->transformed_tables);
  std::free(result);
}

GlyfoPreparedWoff2* glyfo_prepare_woff2(const uint8_t* data, uint32_t length) {
  if (data == nullptr || length < woff2::kSfntHeaderSize) {
    return nullptr;
  }

  // ReadFont rejects TTC collections directly; glyfo operates on single-font SFNTs only.
  woff2::Font font;
  if (!woff2::ReadFont(data, length, &font) ||
      !woff2::NormalizeFont(&font) ||
      !woff2::TransformGlyfAndLocaTables(&font)) {
    return nullptr;
  }

  const std::vector<uint32_t> ordered_tags = font.OutputOrderedTags();

  uint64_t total_transform_length = 0;
  std::vector<woff2::Table> tables;
  tables.reserve(ordered_tags.size());

  for (const uint32_t tag : ordered_tags) {
    const woff2::Font::Table& src_table = font.tables.at(tag);
    const woff2::Font::Table* transformed_table =
        font.FindTable(tag ^ 0x80808080u);
    const woff2::Font::Table* table_to_store =
        transformed_table != nullptr ? transformed_table : &src_table;

    if (total_transform_length >
        std::numeric_limits<uint32_t>::max() - table_to_store->length) {
      return nullptr;
    }
    total_transform_length += table_to_store->length;

    woff2::Table dir_entry{};
    dir_entry.tag = src_table.tag;
    dir_entry.flags = src_table.flag_byte;
    dir_entry.src_length = src_table.length;
    dir_entry.transform_length = table_to_store->length;
    dir_entry.dst_data = table_to_store->data;
    if (transformed_table != nullptr) {
      dir_entry.flags = transformed_table->flag_byte | woff2::kWoff2FlagsTransform;
    }
    tables.push_back(dir_entry);
  }

  if (tables.empty() || tables.size() > std::numeric_limits<uint16_t>::max()) {
    return nullptr;
  }

  uint32_t total_sfnt_size = 0;
  if (!ComputeUncompressedLength(font, &total_sfnt_size)) {
    return nullptr;
  }

  size_t header_and_dir_len = kWoff2HeaderSize;
  for (const auto& table : tables) {
    header_and_dir_len += TableEntrySize(table);
  }
  if (header_and_dir_len > std::numeric_limits<uint32_t>::max()) {
    return nullptr;
  }

  auto* out = static_cast<GlyfoPreparedWoff2*>(
      std::calloc(1, sizeof(GlyfoPreparedWoff2)));
  if (out == nullptr) {
    return nullptr;
  }

  out->header_and_dir = static_cast<uint8_t*>(std::malloc(header_and_dir_len));
  out->transformed_tables = static_cast<uint8_t*>(
      std::malloc(total_transform_length > 0
                      ? static_cast<size_t>(total_transform_length)
                      : 1));
  if (out->header_and_dir == nullptr || out->transformed_tables == nullptr) {
    glyfo_prepare_result_free(out);
    return nullptr;
  }
  out->header_and_dir_len = static_cast<uint32_t>(header_and_dir_len);
  out->transformed_tables_len = static_cast<uint32_t>(total_transform_length);

  // Serialize WOFF2 header (48 bytes). Bytes 8..12 (length) and 20..24
  // (totalCompressedSize) are filled by the JS host after Brotli compression.
  size_t header_offset = 0;
  woff2::StoreU32(woff2::kWoff2Signature, &header_offset, out->header_and_dir);
  woff2::StoreU32(font.flavor, &header_offset, out->header_and_dir);
  woff2::StoreU32(0, &header_offset, out->header_and_dir);  // length placeholder
  woff2::Store16(static_cast<uint16_t>(tables.size()), &header_offset,
                 out->header_and_dir);
  woff2::Store16(0, &header_offset, out->header_and_dir);  // reserved
  woff2::StoreU32(total_sfnt_size, &header_offset, out->header_and_dir);
  woff2::StoreU32(0, &header_offset,
                  out->header_and_dir);  // totalCompressedSize placeholder
  woff2::Store16(1, &header_offset, out->header_and_dir);  // majorVersion
  woff2::Store16(0, &header_offset, out->header_and_dir);  // minorVersion
  woff2::StoreU32(0, &header_offset, out->header_and_dir);  // metaOffset
  woff2::StoreU32(0, &header_offset, out->header_and_dir);  // metaLength
  woff2::StoreU32(0, &header_offset, out->header_and_dir);  // metaOrigLength
  woff2::StoreU32(0, &header_offset, out->header_and_dir);  // privOffset
  woff2::StoreU32(0, &header_offset, out->header_and_dir);  // privLength

  for (const auto& table : tables) {
    StoreTableEntry(table, &header_offset, out->header_and_dir);
  }
  if (header_offset != header_and_dir_len) {
    glyfo_prepare_result_free(out);
    return nullptr;
  }

  size_t stream_offset = 0;
  for (const auto& table : tables) {
    if (table.transform_length > 0) {
      woff2::StoreBytes(table.dst_data, table.transform_length, &stream_offset,
                        out->transformed_tables);
    }
  }
  if (stream_offset != total_transform_length) {
    glyfo_prepare_result_free(out);
    return nullptr;
  }

  return out;
}

}  // extern "C"
