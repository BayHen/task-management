#include <cpuid.h>
#include <stdio.h>

int main(void) {
    unsigned int a, b, c, d;
    if (!__get_cpuid(1, &a, &b, &c, &d)) return 1;
    const unsigned int missing = bit_SSSE3 | bit_SSE4_1 | bit_SSE4_2 | bit_POPCNT;
    if ((c & missing) || !(c & bit_SSE3) || !(c & bit_CMPXCHG16B) ||
        !(d & bit_SSE2)) return 1;
    if (!__get_cpuid(0x80000001, &a, &b, &c, &d) || !(c & 1)) return 1;
    puts("PASS: emulated x86-64-v1; SSE3/CX16/LAHF present; SSSE3/SSE4.1/SSE4.2/POPCNT absent");
    return 0;
}
