// The C driver owns the statement, parameters, busy handler, transaction and
// final reset. No row, column name or SQLite pointer survives this call.
#include <sqlite3.h>

namespace {
bool column_label(JSContext *c,sqlite3_stmt *stmt,int i,Local<String> *out) {
    const char *name=sqlite3_column_name(stmt,i);
    return name && String::NewFromUtf8(c->vm,name).ToLocal(out);
}

Local<Value> cell_value(JSContext *c,sqlite3_stmt *stmt,int i) {
    switch(sqlite3_column_type(stmt,i)){
        case SQLITE_INTEGER:{
            const auto n=sqlite3_column_int64(stmt,i);
            if(n < -9007199254740991LL || n > 9007199254740991LL){
                JS_ThrowRangeError(c,"SQLite integer outside JavaScript safe integer range");
                return {};
            }
            return v8::Number::New(c->vm,static_cast<double>(n));
        }
        case SQLITE_FLOAT:
            return v8::Number::New(c->vm,sqlite3_column_double(stmt,i));
        case SQLITE_TEXT:{
            const auto *data=sqlite3_column_text(stmt,i);
            if(!data){JS_ThrowOutOfMemory(c);return {};}
            Local<String> value;
            if(!String::NewFromUtf8(c->vm,reinterpret_cast<const char *>(data),
                    v8::NewStringType::kNormal,sqlite3_column_bytes(stmt,i)).ToLocal(&value)){
                JS_ThrowRangeError(c,"Invalid string length");
                return {};
            }
            return value;
        }
        case SQLITE_BLOB:{
            const void *data=sqlite3_column_blob(stmt,i);
            const int n=sqlite3_column_bytes(stmt,i);
            if(!data && n){JS_ThrowOutOfMemory(c);return {};}
            auto buffer=v8::ArrayBuffer::New(c->vm,n);
            if(n)std::memcpy(buffer->Data(),data,n);
            return v8::Uint8Array::New(buffer,0,n);
        }
        default:
            return v8::Null(c->vm);
    }
}
}

extern "C" JSValue vessel_read_rows(JSContext *c,sqlite3_stmt *stmt,bool all,
                                    JSValue (*sql_error)(JSContext *,int)) {
    HandleScope query(c->vm);
    TryCatch caught(c->vm);
    auto context=c->current();
    Local<v8::Array> rows;
    if(all)rows=v8::Array::New(c->vm);
    int rc=sqlite3_step(stmt);
    if(rc==SQLITE_DONE)return all ? wrap(c,rows) : JS_UNDEFINED;
    if(rc!=SQLITE_ROW)return sql_error(c,rc);

    // SQLite can recompile a cached SELECT * on the first step. Resolve
    // labels afterwards and share them only within this result set.
    constexpr int capacity=32;
    Local<String> keys[capacity];
    const int count=sqlite3_column_count(stmt);
    for(int i=0;i<count && i<capacity;++i){
        if(!column_label(c,stmt,i,&keys[i]))return JS_ThrowOutOfMemory(c);
    }
    uint32_t index=0;
    do{
        // Release temporary handles before advancing to the next row.
        HandleScope row(c->vm);
        auto obj=Object::New(c->vm,v8::Null(c->vm),nullptr,nullptr,0);
        for(int i=0;i<count;++i){
            Local<String> key;
            if(i<capacity)key=keys[i];
            else if(!column_label(c,stmt,i,&key))return JS_ThrowOutOfMemory(c);
            auto value=cell_value(c,stmt,i);
            if(value.IsEmpty())return failed(c,caught);
            // Duplicate names overwrite in column order, including numeric
            // names and __proto__. No inherited setters may intercept a row.
            if(!obj->CreateDataProperty(context,key,value).FromMaybe(false))return failed(c,caught);
        }
        if(!all)return wrap(c,obj);
        if(!rows->CreateDataProperty(context,index++,obj).FromMaybe(false))return failed(c,caught);
    }while((rc=sqlite3_step(stmt))==SQLITE_ROW);
    if(rc!=SQLITE_DONE)return sql_error(c,rc);
    return wrap(c,rows);
}
