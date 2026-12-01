//! Minimal store-only ZIP writer. The app only needs to bundle a handful of
//! already-compressed MP3s, so compression would add weight without benefit.

use std::io::{self, Write};

struct EntryHeader {
    name: String,
    crc: u32,
    size: u32,
    offset: u32,
}

pub fn build_zip(entries: &[(String, Vec<u8>)]) -> io::Result<Vec<u8>> {
    let mut output = Vec::new();
    let mut headers = Vec::with_capacity(entries.len());

    for (name, data) in entries {
        let name = name.as_bytes();
        let crc = crc32(data);
        let size = data.len() as u32;
        let offset = output.len() as u32;

        write_u32(&mut output, 0x0403_4b50); // local file header
        write_u16(&mut output, 20); // version needed
        write_u16(&mut output, 0); // flags
        write_u16(&mut output, 0); // stored
        write_u16(&mut output, 0); // DOS time
        write_u16(&mut output, 0x0021); // DOS date: 1980-01-01
        write_u32(&mut output, crc);
        write_u32(&mut output, size);
        write_u32(&mut output, size);
        write_u16(&mut output, name.len() as u16);
        write_u16(&mut output, 0); // extra length
        output.write_all(name)?;
        output.write_all(data)?;

        headers.push(EntryHeader {
            name: String::from_utf8_lossy(name).into_owned(),
            crc,
            size,
            offset,
        });
    }

    let central_start = output.len() as u32;
    for header in &headers {
        let name = header.name.as_bytes();
        write_u32(&mut output, 0x0201_4b50); // central directory header
        write_u16(&mut output, 20); // version made by
        write_u16(&mut output, 20); // version needed
        write_u16(&mut output, 0); // flags
        write_u16(&mut output, 0); // stored
        write_u16(&mut output, 0); // DOS time
        write_u16(&mut output, 0x0021); // DOS date
        write_u32(&mut output, header.crc);
        write_u32(&mut output, header.size);
        write_u32(&mut output, header.size);
        write_u16(&mut output, name.len() as u16);
        write_u16(&mut output, 0); // extra length
        write_u16(&mut output, 0); // comment length
        write_u16(&mut output, 0); // disk number
        write_u16(&mut output, 0); // internal attributes
        write_u32(&mut output, 0); // external attributes
        write_u32(&mut output, header.offset);
        output.write_all(name)?;
    }
    let central_size = output.len() as u32 - central_start;

    write_u32(&mut output, 0x0605_4b50); // end of central directory
    write_u16(&mut output, 0);
    write_u16(&mut output, 0);
    write_u16(&mut output, headers.len() as u16);
    write_u16(&mut output, headers.len() as u16);
    write_u32(&mut output, central_size);
    write_u32(&mut output, central_start);
    write_u16(&mut output, 0);
    Ok(output)
}

fn write_u16(output: &mut Vec<u8>, value: u16) {
    output.extend_from_slice(&value.to_le_bytes());
}

fn write_u32(output: &mut Vec<u8>, value: u32) {
    output.extend_from_slice(&value.to_le_bytes());
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for byte in data {
        crc ^= *byte as u32;
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                (crc >> 1) ^ 0xedb8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zip_has_expected_signatures() {
        let archive = build_zip(&[("vocals.mp3".into(), b"mp3-data".to_vec())]).unwrap();
        assert_eq!(&archive[0..4], &0x0403_4b50u32.to_le_bytes());
        assert!(archive.windows(4).any(|window| window == 0x0201_4b50u32.to_le_bytes()));
        assert_eq!(&archive[archive.len() - 22..archive.len() - 18], &0x0605_4b50u32.to_le_bytes());
    }
}
