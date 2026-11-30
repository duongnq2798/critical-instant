# Evidence: the on-target code builds with QNX SDP 8.0

Recorded 2026-11-30 on a Linux x86_64 build host (Ubuntu 24.04) with **QNX SDP 8.0** installed through QNX Software Center 2.0.4 under a QNX Everywhere (non-commercial) licence.

## Toolchain

```
$ source qnx800/qnxsdp-env.sh
$ ntox86_64-gcc --version
ntox86_64-gcc (QNX8.0.0-ra7e8d3cd2255b7b0fd7ed75b5fd7082edd813c9d-1008) 12.2.0
```

## Build

```
$ cd runtime/qnx-agent
$ make ARCH=x86_64
qcc -Vgcc_ntox86_64 -O2 -Wall -Wextra -std=gnu11 -Iinclude -o build/x86_64/instant-demo src/instant_demo.c
$ make ARCH=aarch64le
qcc -Vgcc_ntoaarch64le -O2 -Wall -Wextra -std=gnu11 -Iinclude -o build/aarch64le/instant-demo src/instant_demo.c
```

0 warnings for each target with `-Wall -Wextra`.

## Output

```
build/x86_64/instant-demo:    ELF 64-bit LSB pie executable, x86-64, version 1 (SYSV), dynamically linked, interpreter /usr/lib/ldqnx-64.so.2
build/aarch64le/instant-demo: ELF 64-bit LSB pie executable, ARM aarch64, version 1 (SYSV), dynamically linked, interpreter /usr/lib/ldqnx-64.so.2

sha256
ca34328030b9a8c080f904758829e6f8cd6b0ea4b78a3d35c3821470140e7afe  build/x86_64/instant-demo
6d69e3ed2dc69b5185981dc755c1551ad73cab4193f906e4facc5c3da982607b  build/aarch64le/instant-demo
```

`/usr/lib/ldqnx-64.so.2` is the QNX dynamic loader, so these are QNX 8.0 executables, not Linux ones.

## QNX APIs linked (x86_64, `ntox86_64-nm -D`)

```
U ChannelCreate
U ConnectAttach
U MsgReceive
U MsgReply
U MsgSend
U TraceEvent
U clock_nanosleep
U pthread_setname_np
```

NEEDED: `libc.so.6`, `libgcc_s.so.1` (QNX 8.0 libc).

## Not yet shown here

- Running `instant-demo` on a QNX 8.0 target and capturing a real kernel trace. The build host has no virtualization, so this needs a QEMU/VirtualBox image or a Raspberry Pi. Until then the bundled traces stay labelled **synthetic**.
