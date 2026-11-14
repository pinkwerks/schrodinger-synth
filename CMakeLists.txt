cmake_minimum_required(VERSION 3.22)
project(SchrodingerSynth VERSION 0.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

option(QS_BUILD_PLUGIN "Build the JUCE plugin (needs JUCE)" ON)
set(JUCE_DIR "$ENV{HOME}/src/JUCE" CACHE PATH "JUCE checkout (9.0.4)")

add_subdirectory(core)

if(QS_BUILD_PLUGIN)
    add_subdirectory(${JUCE_DIR} juce EXCLUDE_FROM_ALL)
    add_subdirectory(plugin)
endif()
