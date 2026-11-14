# Schrodinger synth plugin (VST3 + Standalone) and its headless render test.
# Needs the qs_core target and JUCE, both added by the top-level CMakeLists.txt.

juce_add_plugin(SchrodingerSynth
    PRODUCT_NAME "Schrodinger Synth"
    COMPANY_NAME "Schrodinger Synth"
    BUNDLE_ID org.schrodingersynth.plugin
    PLUGIN_MANUFACTURER_CODE Qsyn      # 4 chars, at least one upper-case
    PLUGIN_CODE Sdg1                   # 4 chars, exactly one upper-case
    FORMATS VST3 Standalone
    IS_SYNTH TRUE
    NEEDS_MIDI_INPUT TRUE
    NEEDS_MIDI_OUTPUT FALSE
    IS_MIDI_EFFECT FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS FALSE
    VST3_CATEGORIES Instrument Synth
    NEEDS_WEB_BROWSER FALSE
    NEEDS_CURL FALSE
    COPY_PLUGIN_AFTER_BUILD FALSE)

target_sources(SchrodingerSynth
    PRIVATE
        Source/PluginProcessor.cpp
        Source/PluginEditor.cpp
        Source/WaterfallComponent.cpp)

# PUBLIC so qs_plugin_render compiles the JUCE headers with the same settings.
target_compile_definitions(SchrodingerSynth
    PUBLIC
        JUCE_WEB_BROWSER=0
        JUCE_USE_CURL=0
        JUCE_VST3_CAN_REPLACE_VST2=0
        JUCE_JACK=0)

target_link_libraries(SchrodingerSynth
    PRIVATE
        qs_core
        juce::juce_audio_utils
        juce::juce_opengl
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_warning_flags)

# Offline acceptance test. A plain executable on the shared-code library, set up
# the way JUCE sets up its own wrapper targets: link the shared code, and re-export
# its include directories rather than linking JUCE modules a second time.
add_executable(qs_plugin_render render/qs_plugin_render.cpp)
target_include_directories(qs_plugin_render
    PRIVATE $<TARGET_PROPERTY:SchrodingerSynth,INCLUDE_DIRECTORIES>)
target_link_libraries(qs_plugin_render PRIVATE SchrodingerSynth)
set_target_properties(qs_plugin_render PROPERTIES
    POSITION_INDEPENDENT_CODE TRUE
    VISIBILITY_INLINES_HIDDEN TRUE
    CXX_VISIBILITY_PRESET hidden)

# Unit test for the waterfall's row normalisation and ring indexing (no JUCE, no GL).
add_executable(qs_plugin_waterfall_test test/waterfall_math_test.cpp)
target_include_directories(qs_plugin_waterfall_test PRIVATE Source)
target_link_libraries(qs_plugin_waterfall_test PRIVATE qs_core)
