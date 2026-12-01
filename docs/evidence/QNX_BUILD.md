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
qcc -Vgcc_ntox86_64 -O2 -Wall -Wextra -std=gnu11 -Iinclude -o build/x86_64/instant-rm src/instant_rm.c
$ make ARCH=aarch64le
qcc -Vgcc_ntoaarch64le -O2 -Wall -Wextra -std=gnu11 -Iinclude -o build/aarch64le/instant-demo src/instant_demo.c
qcc -Vgcc_ntoaarch64le -O2 -Wall -Wextra -std=gnu11 -Iinclude -o build/aarch64le/instant-rm src/instant_rm.c
```

0 warnings for each target with `-Wall -Wextra`.

## Output

```
build/x86_64/instant-demo:    ELF 64-bit LSB pie executable, x86-64, version 1 (SYSV), dynamically linked, interpreter /usr/lib/ldqnx-64.so.2
build/aarch64le/instant-demo: ELF 64-bit LSB pie executable, ARM aarch64, version 1 (SYSV), dynamically linked, interpreter /usr/lib/ldqnx-64.so.2

sha256, 2026-11-30 build (the one used for the trace captures)
ca34328030b9a8c080f904758829e6f8cd6b0ea4b78a3d35c3821470140e7afe  build/x86_64/instant-demo
6d69e3ed2dc69b5185981dc755c1551ad73cab4193f906e4facc5c3da982607b  build/aarch64le/instant-demo

sha256, 2026-12-01 build (adds instant-rm and the demo's -r flag; used for /dev/instant)
f1fbbfcaddd98092760a5263b3d9340ec86f59b021d5a0c34465710dd9168414  build/x86_64/instant-demo
069c4611b03e5a925884db3f2a1d6d11f2d0255bbc6015614c6f1d7096d74896  build/aarch64le/instant-demo
4d6b12438bf9ecb82bf2ba477f328e67078d04b61d69caff6d5f9612dc8b353d  build/x86_64/instant-rm
bfd299d7a3c31bb8386fc2d93b25b21cb48195957ac49c91704af3dfb5db53d1  build/aarch64le/instant-rm

sha256, 2026-12-01 rebuild of instant-rm (80-column /dev/instant layout; instant-demo unchanged)
73cc8072065baad959a09d5b89fe534a1106e28f8fc7652b43f3e480354a4310  build/x86_64/instant-rm
441c5084831f01927c2c5f32ff5cc7dca7cbb21961f6ed484f9fdbb8dab8103d  build/aarch64le/instant-rm
```

`/usr/lib/ldqnx-64.so.2` is the QNX dynamic loader, so these are QNX 8.0 executables, not Linux ones.

## QNX APIs linked by instant-rm (x86_64, `ntox86_64-nm -D`)

The resource manager framework ([/dev/instant evidence](QNX_DEV_INSTANT.md)):

```
U dispatch_block
U dispatch_context_alloc
U dispatch_create
U dispatch_handler
U iofunc_attr_init_sized
U iofunc_func_init
U iofunc_read_verify
U iofunc_write_verify
U resmgr_attach
U resmgr_msgread
```

## QNX APIs linked by instant-demo (x86_64, `ntox86_64-nm -D`)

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

- Running on a target: see [QNX_CAPTURE.md](QNX_CAPTURE.md) (QNX 8.0 in VirtualBox, real traces captured) and [QNX_DEV_INSTANT.md](QNX_DEV_INSTANT.md) (the resource manager serving /dev/instant).
