# Build the Critical Instant on-target components with the QNX SDP 8.0 toolchain.
#
#   source ~/qnx800/qnxsdp-env.sh          # sets QNX_HOST / QNX_TARGET
#   make ARCH=x86_64                         # QEMU x86_64 target
#   make ARCH=aarch64le                      # Raspberry Pi 4/5, QEMU aarch64
#
ARCH ?= x86_64
CC   := qcc -Vgcc_nto$(ARCH)
CFLAGS ?= -O2 -Wall -Wextra -std=gnu11 -Iinclude
OUT  := build/$(ARCH)

all: $(OUT)/instant-demo $(OUT)/instant-rm

$(OUT)/instant-demo: src/instant_demo.c include/instant_probe.h include/instant_live.h | $(OUT)
	$(CC) $(CFLAGS) -o $@ src/instant_demo.c

$(OUT)/instant-rm: src/instant_rm.c | $(OUT)
	$(CC) $(CFLAGS) -o $@ src/instant_rm.c

$(OUT):
	mkdir -p $@

clean:
	rm -rf build

.PHONY: all clean
