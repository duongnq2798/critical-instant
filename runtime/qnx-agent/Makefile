# Build the OBSIDIAN on-target components with the QNX SDP 8.0 toolchain.
#
#   source ~/qnx800/qnxsdp-env.sh          # sets QNX_HOST / QNX_TARGET
#   make ARCH=x86_64                         # QEMU x86_64 target
#   make ARCH=aarch64le                      # Raspberry Pi 4/5, QEMU aarch64
#
ARCH ?= x86_64
CC   := qcc -Vgcc_nto$(ARCH)
CFLAGS ?= -O2 -Wall -Wextra -std=gnu11 -Iinclude
OUT  := build/$(ARCH)

all: $(OUT)/obsidian-demo

$(OUT)/obsidian-demo: src/obsidian_demo.c include/obsidian_probe.h | $(OUT)
	$(CC) $(CFLAGS) -o $@ src/obsidian_demo.c

$(OUT):
	mkdir -p $@

clean:
	rm -rf build

.PHONY: all clean
