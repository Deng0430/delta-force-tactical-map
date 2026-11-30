"""Read only APK/container directory metadata over ADB; never extract assets.

Reads bounded byte ranges into RAM. Does not pull a full APK, write to the
device, read account files, look for keys, attach to a process, or decrypt data.
"""
import argparse
import io
import json
import hashlib
import shlex
import struct
import subprocess
import zipfile


class AdbFile(io.RawIOBase):
    def __init__(self, adb, serial, path):
        if not path.startswith('/data/app/') or not path.endswith('.apk'):
            raise ValueError('Only an observed installed APK path is accepted.')
        self.adb, self.serial, self.path = adb, serial, path
        self.position = 0
        self.transferred = 0
        self.size = int(self.command('stat -c %s ' + shlex.quote(path)).strip())

    def command(self, command):
        result = subprocess.run([self.adb, '-s', self.serial, 'exec-out', command],
                                capture_output=True, timeout=25)
        if result.returncode:
            raise OSError(result.stderr.decode('utf-8', errors='replace')[:300])
        return result.stdout

    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.position

    def seek(self, offset, whence=0):
        target = offset if whence == 0 else self.position+offset if whence == 1 else self.size+offset
        if target < 0: raise ValueError('Negative seek')
        self.position = target
        return target

    def read(self, size=-1):
        if size < 0: size = self.size-self.position
        size = min(size, max(0, self.size-self.position))
        if size == 0: return b''
        if size > 4*1024*1024: raise ValueError('Metadata read exceeds 4 MiB limit.')
        block = 65536
        start = self.position//block
        offset = self.position % block
        count = (offset+size+block-1)//block
        if self.transferred+count*block > 32*1024*1024:
            raise ValueError('Total metadata-read budget exceeded.')
        raw = self.command(f'dd if={shlex.quote(self.path)} bs={block} skip={start} count={count}')
        self.transferred += len(raw)
        data = raw[offset:offset+size]
        if len(data) != size: raise OSError('Short remote read')
        self.position += len(data)
        return data


class SubFile(io.RawIOBase):
    def __init__(self, parent, offset, size):
        self.parent, self.offset, self.size, self.position = parent, offset, size, 0
    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.position
    def seek(self, offset, whence=0):
        target = offset if whence == 0 else self.position+offset if whence == 1 else self.size+offset
        if target < 0: raise ValueError('Negative seek')
        self.position = target
        return target
    def read(self, size=-1):
        if size < 0: size = self.size-self.position
        size = min(size, max(0, self.size-self.position))
        self.parent.seek(self.offset+self.position)
        data = self.parent.read(size); self.position += len(data)
        return data


def stored_entry_file(file, entry):
    if entry.compress_type != zipfile.ZIP_STORED or entry.flag_bits & 1:
        return None
    file.seek(entry.header_offset)
    header = file.read(30)
    if header[:4] != b'PK\x03\x04': raise ValueError('Invalid local ZIP header')
    name_size, extra_size = struct.unpack_from('<HH', header, 26)
    return SubFile(file, entry.header_offset+30+name_size+extra_size, entry.file_size)


def is_container(name):
    lower = name.lower()
    return lower.endswith(('.pak','.utoc','.ucas','.obb')) or lower.endswith('.obb.png')


def inspect_header(file):
    file.seek(0); first = file.read(min(16,file.size))
    result = {'size_bytes': file.size, 'signature_hex': first.hex()}
    if first.startswith(b'PK\x03\x04'):
        result['format'] = 'ZIP container'
    elif first.startswith(b'-==--==--==--==-'):
        result['format'] = 'Unreal IoStore TOC'
    else:
        result['format'] = 'not_identified_by_header'
    n = min(1024,file.size);file.seek(-n,2);tail = file.read(n)
    magic = struct.pack('<I',0x5A6F12E1)
    offset = tail.rfind(magic)
    if offset >= 0 and offset+24 <= len(tail):
        version,index_offset,index_size = struct.unpack_from('<IQQ',tail,offset+4)
        if 1 <= version <= 20 and index_offset+index_size <= file.size:
            result.update(format='Unreal Pak (standard footer candidate)',pak_version=version,
                          index_offset=index_offset,index_size=index_size,
                          payload_encryption='not_determined_from_footer')
            if version >= 7 and offset >= 17 and tail[offset-1] in (0,1):
                result['index_encrypted'] = bool(tail[offset-1])
                result['encryption_guid_nonzero'] = any(tail[offset-17:offset-1])
                # A public key IDENTIFIER fingerprint, never an AES key.
                result['encryption_guid_fingerprint'] = hashlib.sha256(tail[offset-17:offset-1]).hexdigest()[:12]
    return result


def catalog(file, depth=0):
    with zipfile.ZipFile(file) as archive:
        entries = archive.infolist()
        resources = [e for e in entries if is_container(e.filename)]
        output = {'entry_count':len(entries),
                  'engine_libraries':[e.filename for e in entries if e.filename.lower().endswith(('/libue4.so','/libunreal.so'))],
                  'asset_entries_sample':[e.filename for e in entries if e.filename.startswith('assets/')][:24],
                  'non_container_names_sample':[e.filename for e in entries if not is_container(e.filename) and not e.filename.endswith('.sig')][:24] if depth else [],
                  'resource_container_count':len(resources),'resource_containers':[]}
        for entry in resources[:64]:
            item={'name':entry.filename,'size_bytes':entry.file_size,'zip_compression':entry.compress_type}
            child = stored_entry_file(file,entry)
            if child is not None:
                item.update(inspect_header(child))
                if item['format']=='ZIP container' and depth < 1:
                    item['nested_directory']=catalog(child,depth+1)
            else:
                item['inspection']='Compressed/encrypted ZIP entry; payload not read.'
            output['resource_containers'].append(item)
        inspected=[r for r in output['resource_containers'] if r.get('pak_version') is not None]
        output['pak_footer_summary']={
            'inspected_paks':len(inspected),
            'encrypted_indexes':sum(r.get('index_encrypted') is True for r in inspected),
            'unencrypted_indexes':sum(r.get('index_encrypted') is False for r in inspected),
            'key_identifier_groups':len({r['encryption_guid_fingerprint'] for r in inspected if r.get('encryption_guid_nonzero')})}
        return output


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--adb',required=True)
    parser.add_argument('--serial',required=True)
    parser.add_argument('--apk',required=True)
    args=parser.parse_args()
    file=AdbFile(args.adb,args.serial,args.apk)
    result={'mode':'read_only_metadata_no_extraction_no_decryption','apk_size_bytes':file.size,
            'directory':catalog(file)}
    result['metadata_bytes_read_over_usb']=file.transferred
    print(json.dumps(result,ensure_ascii=False,indent=2))


if __name__=='__main__':main()
