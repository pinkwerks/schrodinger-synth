add_library(qs_core STATIC src/engine.cpp src/poly.cpp src/lanes.cpp)
target_include_directories(qs_core PUBLIC include)
set_target_properties(qs_core PROPERTIES POSITION_INDEPENDENT_CODE ON)
target_compile_options(qs_core PRIVATE -Wall -Wextra)
# The lane kernels fix their own roundings (src/lanes.h): no compiler-made FMA there. The
# AVX2 and AVX-512 kernels get their instruction sets per function, so the library stays a
# baseline x86-64 build.
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
    set_source_files_properties(src/lanes.cpp PROPERTIES COMPILE_OPTIONS -ffp-contract=off)
endif()

add_executable(qs_tests tests/tests.cpp)
target_include_directories(qs_tests PRIVATE src)  # physics.h: the lattice tests build H themselves
target_link_libraries(qs_tests PRIVATE qs_core)

add_executable(qs_render ../tools/qs_render.cpp)
target_link_libraries(qs_render PRIVATE qs_core)

add_executable(qs_song ../tools/qs_song.cpp)
target_link_libraries(qs_song PRIVATE qs_core)

# SIMD-across-voices benchmark (see core/bench/cn_lanes.h)
foreach(variant IN ITEMS native avx2)
    if(variant STREQUAL "native")
        set(qs_bench_name qs_bench_lanes)
        set(qs_bench_arch -march=native)
    else()
        set(qs_bench_name qs_bench_lanes_avx2)
        set(qs_bench_arch -march=x86-64-v3)
    endif()
    add_executable(${qs_bench_name} bench/bench_lanes.cpp)
    target_include_directories(${qs_bench_name} PRIVATE src bench)
    target_link_libraries(${qs_bench_name} PRIVATE qs_core)
    target_compile_options(${qs_bench_name} PRIVATE -O3 ${qs_bench_arch} -ffp-contract=fast)
endforeach()

# formant voice for python/choir.py ("quantum choir")
add_executable(choir_filter ../tools/choir_filter.cpp)
